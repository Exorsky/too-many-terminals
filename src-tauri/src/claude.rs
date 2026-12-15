use std::sync::OnceLock;

use crate::shell::Platform;

/// Builds the program + args to launch the Claude CLI.
pub fn claude_command(platform: Platform, flags: &[String]) -> (String, Vec<String>) {
    cli_command(platform, "claude", flags)
}

/// Builds the program + args to launch an agent CLI (`claude`, `qwen`).
///
/// On Windows both are npm `.cmd` shims (or a native exe); a pty can't
/// resolve `.cmd` files directly, so we go through `cmd.exe /c`.
pub fn cli_command(platform: Platform, program: &str, flags: &[String]) -> (String, Vec<String>) {
    match platform {
        Platform::Windows => {
            let mut args = vec!["/c".to_string(), program.to_string()];
            args.extend(flags.iter().cloned());
            ("cmd.exe".to_string(), args)
        }
        _ => (program.to_string(), flags.to_vec()),
    }
}

/// Flags for a Qwen Code session: which model (a server from the user's own
/// `modelProviders`, see `qwen.rs`) and, when resuming, which session.
pub fn qwen_flags(model: Option<&str>, resume: Option<&str>, fork: bool) -> Vec<String> {
    let mut flags = Vec::new();
    if let Some(model) = model {
        flags.extend(["--model".to_string(), model.to_string()]);
    }
    if let Some(id) = resume {
        flags.extend(resume_flags(id, fork));
    }
    flags
}

/// Flags to resume a past session; `fork` adds `--fork-session`, continuing
/// it under a new id instead of the same one (both CLIs take it after
/// `--resume <id>`).
pub fn resume_flags(session_id: &str, fork: bool) -> Vec<String> {
    let mut flags = vec!["--resume".to_string(), session_id.to_string()];
    if fork {
        flags.push("--fork-session".to_string());
    }
    flags
}

/// Whether Claude Code will ask about trusting `cwd` before it starts: it does
/// unless the folder, or one it's in, was trusted before. `config` is its
/// `.claude.json`. Only read, never written: trusting a folder is the person's
/// call. A file that can't be read says nothing, so then neither do we.
pub fn asks_for_trust(config: &str, cwd: &std::path::Path) -> bool {
    let Ok(config) = serde_json::from_str::<serde_json::Value>(config) else { return false };
    let Some(projects) = config.get("projects").and_then(serde_json::Value::as_object) else { return false };
    let key = |p: &std::path::Path| p.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/");
    let trusted: std::collections::HashSet<String> = projects
        .iter()
        .filter(|(_, p)| p.get("hasTrustDialogAccepted").and_then(serde_json::Value::as_bool) == Some(true))
        .map(|(path, _)| path.replace('\\', "/"))
        .collect();
    // The path as given and as resolved: Claude keys by the resolved one
    // (/private/tmp for /tmp).
    let real = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    !cwd.ancestors().chain(real.ancestors()).any(|dir| trusted.contains(&key(dir)))
}

/// Where Claude Code keeps what it remembers per folder.
pub fn config_file() -> Option<std::path::PathBuf> {
    std::env::var_os("CLAUDE_CONFIG_DIR").map(std::path::PathBuf::from).or_else(dirs::home_dir).map(|d| d.join(".claude.json"))
}

/// GUI apps launched from Finder/dock (macOS) or a desktop launcher (Linux)
/// inherit a minimal PATH that usually misses `claude`. Resolve the login
/// shell's PATH once and reuse it for every pty we spawn.
pub fn login_shell_path() -> Option<&'static str> {
    static PATH: OnceLock<Option<String>> = OnceLock::new();
    PATH.get_or_init(compute_login_shell_path).as_deref()
}

#[cfg(windows)]
fn compute_login_shell_path() -> Option<String> {
    None // Windows GUI apps inherit the full user PATH already.
}

#[cfg(not(windows))]
fn compute_login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
    let output = std::process::Command::new(&shell)
        .args(["-lc", "echo $PATH"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if path.is_empty() { None } else { Some(path) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trust_covers_the_folders_inside() {
        let config = r#"{"projects":{"/nope/scratch":{"hasTrustDialogAccepted":true},"/nope/seen":{"hasTrustDialogAccepted":false}}}"#;
        let asks = |p: &str| asks_for_trust(config, std::path::Path::new(p));
        assert!(!asks("/nope/scratch"));
        assert!(!asks("/nope/scratch/cc4b97fb"));
        assert!(asks("/nope/scratch-other"));
        assert!(asks("/nope/seen"), "known, but never trusted");
        assert!(!asks_for_trust("not json", std::path::Path::new("/x")), "unknown: say nothing");
    }


    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn windows_wraps_in_cmd() {
        let (cmd, args) = claude_command(Platform::Windows, &[]);
        assert_eq!(cmd, "cmd.exe");
        assert_eq!(args, s(&["/c", "claude"]));
    }

    #[test]
    fn windows_passes_flags_through() {
        let (cmd, args) = claude_command(Platform::Windows, &s(&["--resume", "abc"]));
        assert_eq!(cmd, "cmd.exe");
        assert_eq!(args, s(&["/c", "claude", "--resume", "abc"]));
    }

    #[test]
    fn unix_runs_claude_directly() {
        for platform in [Platform::MacOs, Platform::Linux] {
            let (cmd, args) = claude_command(platform, &s(&["--resume", "abc"]));
            assert_eq!(cmd, "claude");
            assert_eq!(args, s(&["--resume", "abc"]));
        }
    }

    #[test]
    fn qwen_goes_through_cmd_on_windows_with_model_and_resume() {
        let flags = qwen_flags(Some("Qwen4-35B-A3B"), Some("abc"), false);
        let (cmd, args) = cli_command(Platform::Windows, "qwen", &flags);
        assert_eq!(cmd, "cmd.exe");
        assert_eq!(args, s(&["/c", "qwen", "--model", "Qwen4-35B-A3B", "--resume", "abc"]));
        assert_eq!(cli_command(Platform::Linux, "qwen", &[]).0, "qwen");
        assert!(qwen_flags(None, None, false).is_empty());
    }

    #[test]
    fn resume_flags_shape() {
        assert_eq!(resume_flags("xyz", false), s(&["--resume", "xyz"]));
        assert_eq!(resume_flags("xyz", true), s(&["--resume", "xyz", "--fork-session"]));
    }

    #[test]
    fn forking_only_with_a_resume_id() {
        assert_eq!(qwen_flags(None, Some("abc"), true), s(&["--resume", "abc", "--fork-session"]));
        assert!(qwen_flags(None, None, true).is_empty(), "nothing to fork without a resume id");
    }
}
