//! A session's own git worktree: a checkout of the project on a branch of
//! its own, so two agents in one project don't edit the same files. The app
//! makes it itself (rather than through `claude`/`qwen` worktree flags) so
//! both agents behave the same and neither CLI asks about it on exit.
//!
//! Worktrees live under `~/.tmt/worktrees/<repo>/<slug>`, next to the scratch
//! dirs and outside the repo, so its `.gitignore` never has to know. The
//! branch is `tmt/<slug>`. See docs/features/qwen.md.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::git::git;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub branch: String,
}

/// A branch-safe slug from a session name: ASCII letters and digits, words
/// joined by `-`, at most 40 characters. A name with nothing usable in it
/// (all Cyrillic, say) becomes `session`.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
        if out.len() >= 40 {
            break;
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() { "session".to_string() } else { out }
}

fn root(home: &Path, repo: &Path) -> PathBuf {
    let name = repo.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "repo".into());
    home.join(".tmt").join("worktrees").join(name)
}

fn run(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = git(dir).args(args).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn branch_exists(repo: &Path, branch: &str) -> bool {
    run(repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok()
}

/// Makes a worktree for `repo` on a new branch from its current HEAD. A slug
/// already taken (by a folder or a branch) gets `-2`, `-3`… rather than
/// reusing someone else's work.
/// A folder outside any repo is refused up front, in words, rather than with
/// git's "fatal: not a git repository" (and before `~/.tmt/worktrees` is touched).
pub fn create(home: &Path, repo: &Path, name: &str) -> Result<Worktree, String> {
    if crate::git::toplevel(repo).is_none() {
        return Err(format!("{} is not a git repository", repo.display()));
    }
    let base = slug(name);
    let dir = root(home, repo);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    for n in 1..100 {
        let s = if n == 1 { base.clone() } else { format!("{base}-{n}") };
        let path = dir.join(&s);
        let branch = format!("tmt/{s}");
        if path.exists() || branch_exists(repo, &branch) {
            continue;
        }
        let path_str = path.to_string_lossy().into_owned();
        run(repo, &["worktree", "add", "-q", "-b", &branch, &path_str])?;
        return Ok(Worktree { path: path_str, branch });
    }
    Err("no free worktree name".into())
}

/// Whether removing this worktree would lose anything: uncommitted changes in
/// it, or commits on its branch that no other branch has.
pub fn has_work(repo: &Path, wt: &Worktree) -> bool {
    // A git that fails to answer counts as work: removing deletes the branch.
    // A folder or branch already gone by hand holds nothing to lose.
    let dirty = Path::new(&wt.path).exists()
        && run(Path::new(&wt.path), &["status", "--porcelain"]).map(|s| !s.trim().is_empty()).unwrap_or(true);
    // `--exclude` before `--branches` takes the name without `refs/heads/`.
    let exclude = format!("--exclude={}", wt.branch);
    let unmerged = branch_exists(repo, &wt.branch) && run(repo, &["rev-list", "--count", &wt.branch, "--not", &exclude, "--branches"])
        .map(|n| n.trim() != "0")
        .unwrap_or(true);
    dirty || unmerged
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Removed {
    Removed,
    /// Not removed: it holds work, and `force` wasn't given.
    HasWork,
}

/// Removes the worktree and its branch — unless it holds work and `force` is
/// false, in which case nothing is touched and the caller asks the user.
pub fn remove(repo: &Path, wt: &Worktree, force: bool) -> Result<Removed, String> {
    if !force && has_work(repo, wt) {
        return Ok(Removed::HasWork);
    }
    if Path::new(&wt.path).exists() {
        run(repo, &["worktree", "remove", "--force", &wt.path])?;
    } else {
        // Deleted by hand: drop git's record of it so the branch can go.
        let _ = run(repo, &["worktree", "prune"]);
    }
    if branch_exists(repo, &wt.branch) {
        run(repo, &["branch", "-D", &wt.branch])?;
    }
    Ok(Removed::Removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_are_branch_safe() {
        assert_eq!(slug("Tests for qwen transcripts!"), "tests-for-qwen-transcripts");
        assert_eq!(slug("  PROJ-12 · fix  it "), "proj-12-fix-it");
        assert_eq!(slug("Сводка логов"), "session");
        assert!(slug(&"a".repeat(100)).len() <= 40);
    }

    #[test]
    fn a_folder_outside_any_repo_gets_no_worktree() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("notes");
        std::fs::create_dir(&folder).unwrap();
        let err = create(tmp.path(), &folder, "x").unwrap_err();
        assert_eq!(err, format!("{} is not a git repository", folder.display()));
        assert!(!tmp.path().join(".tmt").exists());
    }

    /// A real repo: create, see work appear, refuse to drop it, force it.
    #[test]
    fn create_then_remove_only_when_nothing_would_be_lost() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("proj");
        std::fs::create_dir(&repo).unwrap();
        let g = |dir: &Path, args: &[&str]| {
            git(dir).args(args).env("GIT_AUTHOR_NAME", "t").env("GIT_AUTHOR_EMAIL", "t@t")
                .env("GIT_COMMITTER_NAME", "t").env("GIT_COMMITTER_EMAIL", "t@t").output()
        };
        if g(&repo, &["init", "-q"]).map(|o| !o.status.success()).unwrap_or(true) {
            return; // no git on this machine
        }
        std::fs::write(repo.join("a.txt"), "1\n").unwrap();
        g(&repo, &["add", "."]).unwrap();
        g(&repo, &["commit", "-qm", "start"]).unwrap();

        let home = tmp.path().join("home");
        let wt = create(&home, &repo, "Fix the thing").unwrap();
        assert_eq!(wt.branch, "tmt/fix-the-thing");
        assert!(Path::new(&wt.path).join("a.txt").exists());
        assert!(wt.path.contains("worktrees"));
        // Same name again: a second worktree, not the first one reused.
        let second = create(&home, &repo, "Fix the thing").unwrap();
        assert_eq!(second.branch, "tmt/fix-the-thing-2");

        // Fresh, untouched: nothing to lose, removed without asking.
        assert_eq!(remove(&repo, &second, false), Ok(Removed::Removed));
        assert!(!Path::new(&second.path).exists());
        assert!(!branch_exists(&repo, &second.branch));

        // A commit on its branch is work; so is a file left uncommitted.
        std::fs::write(Path::new(&wt.path).join("a.txt"), "1\n2\n").unwrap();
        g(Path::new(&wt.path), &["commit", "-qam", "work"]).unwrap();
        assert_eq!(remove(&repo, &wt, false), Ok(Removed::HasWork));
        assert!(Path::new(&wt.path).exists());
        assert_eq!(remove(&repo, &wt, true), Ok(Removed::Removed));
        assert!(!branch_exists(&repo, &wt.branch));

        // Its folder and branch already removed by hand: nothing to ask about.
        let third = create(&home, &repo, "Gone").unwrap();
        g(&repo, &["worktree", "remove", "--force", &third.path]).unwrap();
        g(&repo, &["branch", "-D", &third.branch]).unwrap();
        assert!(!has_work(&repo, &third));
        // A git that can't answer is not taken for "nothing to lose".
        let plain = tmp.path().join("plain");
        std::fs::create_dir(&plain).unwrap();
        assert!(has_work(&repo, &Worktree { path: plain.display().to_string(), branch: "tmt/none".into() }));
    }
}
