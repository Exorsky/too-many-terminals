use portable_pty::CommandBuilder;
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::claude::{claude_command, cli_command, login_shell_path, qwen_flags, resume_flags};
use crate::dotenv;
use crate::env_sources;
use crate::files;
use crate::hooks;
use crate::pty::PtyManager;
use crate::session_history::{projects_root, SessionHistoryEntry};
use crate::settings::{self, AppSettings};
use crate::shell::{all_shell_options, shell_option, Platform, ShellOption};
use crate::workspace::{self, WorkspaceState};
use crate::HookEnv;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PtyExitPayload {
    tab_id: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ClaudeSessionResolvedPayload {
    tab_id: String,
    session_id: String,
}

/// How long to keep polling for a freshly spawned Claude tab's session file
/// before giving up (it just won't be resumable next launch).
const SESSION_ID_POLL_ATTEMPTS: u32 = 30;
const SESSION_ID_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(1);

#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    ptys: State<'_, PtyManager>,
    hook_env: State<'_, HookEnv>,
    tab_id: String,
    kind: String,
    cwd: String,
    resume_session_id: Option<String>,
    fork_session: Option<bool>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    agent: Option<String>,
    model: Option<String>,
    env_dir: Option<String>,
    worker: Option<bool>,
) -> Result<(), String> {
    let platform = Platform::current();
    // `kind == "claude"` is "an agent's terminal"; `agent` says which one.
    // Absent means Claude, so every caller from before Qwen stays as it was.
    let qwen = kind == "claude" && agent.as_deref() == Some("qwen");
    let fork = fork_session.unwrap_or(false);
    // An OpenRouter model goes to the provider Settings › Providers › routing
    // asks for; if the copy can't be written, it runs as OpenRouter chooses.
    let routed = match (&model, qwen) {
        (Some(id), true) => crate::qwen::routed_user_model(id, &load_settings().providers.routing).ok(),
        _ => None,
    };
    let (program, args) = if qwen {
        cli_command(platform, "qwen", &qwen_flags(routed.as_deref().or(model.as_deref()), resume_session_id.as_deref(), fork))
    } else if kind == "claude" {
        let flags = resume_session_id
            .as_deref()
            .map(|id| resume_flags(id, fork))
            .unwrap_or_default();
        claude_command(platform, &flags)
    } else {
        let option =
            shell_option(platform, &kind).ok_or_else(|| format!("Unknown shell: {kind}"))?;
        (option.command.to_string(), Vec::new())
    };

    // A fresh (non-resumed) Claude tab doesn't have a session id yet — snapshot
    // existing transcripts now so we can spot the new one once the CLI writes it.
    // Qwen reports its session id in the SessionStart hook, and its transcripts
    // live elsewhere (~/.qwen), so the poll is Claude's alone.
    let learn_session = kind == "claude" && !qwen && resume_session_id.is_none();
    let session_watch = learn_session
        .then(projects_root)
        .flatten()
        .map(|root| (root.clone(), crate::session_history::existing_session_ids(&root, &cwd)));

    let mut cmd = CommandBuilder::new(program);
    cmd.args(args);
    cmd.cwd(cwd.clone());

    // The folder's own `.env`, so a session starts already holding the
    // project's credentials — see docs/features/env-loading.md. Applied
    // *before* our own variables below on purpose: that ordering, plus the
    // reserved-name filter in `dotenv`, means nothing in a `.env` can shadow
    // PATH/TERM or hijack the hook pipe.
    // A session in a worktree runs in a checkout with no `.env` of its own
    // (it's git-ignored): `env_dir` points back at the project's.
    let env_root = env_dir.unwrap_or_else(|| cwd.clone());
    let dotenv = dotenv::load(std::path::Path::new(&env_root));
    if let Some(loaded) = &dotenv {
        for (key, value) in &loaded.pairs {
            cmd.env(key, value);
        }
    }

    cmd.env("TERM", "xterm-256color");
    if let Some(path) = login_shell_path() {
        cmd.env("PATH", path);
    }
    // With MSYSTEM set (the app was started from Git Bash), Qwen runs its
    // hooks and shell commands through the first bash.exe on PATH — often
    // WSL's, in System32, which can't run our hook exe, so every hook fails
    // silently. Without it Qwen uses cmd.exe, as when the app starts from the
    // Start menu. See docs/features/qwen.md.
    if qwen {
        cmd.env_remove("MSYSTEM");
    }
    // A model whose key was put in Settings › Providers: the key lives in the
    // OS's store, and Qwen Code reads it from its `envKey` variable, so it
    // goes into this session's environment — and no other's.
    if qwen {
        let settings = crate::qwen::read_settings();
        let env_key = crate::qwen::parse(&settings)
            .models
            .into_iter()
            .find(|m| Some(&m.id) == model.as_ref())
            .and_then(|m| m.env_key)
            .filter(|k| crate::providers::valid_env_key(k));
        if let Some(env_key) = env_key {
            if let Some(key) = crate::providers::key_get(&env_key) {
                cmd.env(env_key, key);
            }
        }
    }
    // Opened by an agent: no memory subagents after each answer (qwen.rs).
    if qwen && worker == Some(true) {
        if let Some(path) = dirs::home_dir().and_then(|h| crate::qwen::worker_defaults(&h).ok()) {
            cmd.env("QWEN_CODE_SYSTEM_DEFAULTS_PATH", path);
        }
    }

    // Wire up Claude Code's own hooks (status updates, auto-naming) — see
    // docs/features/tab-status-and-naming.md. Silently skipped if we can't
    // resolve our own exe path; a Claude tab still works fine without them.
    if kind == "claude" {
        // Qwen's hooks are installed once, user-wide, at launch (lib.rs).
        if let (false, Ok(exe)) = (qwen, std::env::current_exe()) {
            let _ = hooks::install_hooks(std::path::Path::new(&cwd), &exe.to_string_lossy());
        }
        cmd.env("TOO_MANY_TERMINALS_TAB_ID", tab_id.clone());
        // `tmt list|start|todo…` — this exe as the agent's way to the app
        // (cli.rs). Without `TMT` the SessionStart hook says nothing of it.
        if let (true, Ok(exe)) = (agent_control(), std::env::current_exe()) {
            cmd.env("TMT", exe);
            let path = login_shell_path().map(str::to_string).or_else(|| std::env::var("PATH").ok()).unwrap_or_default();
            let shim = dirs::home_dir().and_then(|h| crate::cli::install_shim(&h).ok());
            if let Some(path) = shim.and_then(|dir| crate::cli::prepend_path(&dir, &path)) {
                cmd.env("PATH", path);
            }
        }
        cmd.env("TOO_MANY_TERMINALS_PIPE", hook_env.pipe_path.clone());
        // A resumed tab already has a meaningful name — don't let the next
        // prompt trigger another auto-rename.
        if resume_session_id.is_some() {
            hooks::mark_named(&tab_id);
        }
    }

    // The receipt, written into the terminal ahead of the process's own output
    // so the hand-off is visible at the moment it happens. Covers every source
    // a session here draws on, not just the `.env` we applied ourselves — the
    // `settings.json` blocks are gated on `kind == "claude"` because that's the
    // only kind they actually reach. Key names only; values stay in this
    // process. Sent before `on_data` moves into the closure below;
    // `Channel::send` only needs `&self`.
    let receipt = env_sources::collect(std::path::Path::new(&env_root), dotenv.as_ref())
        .receipt(kind == "claude" && !qwen);
    if !receipt.is_empty() {
        let _ = on_data.send(InvokeResponseBody::Raw(receipt.into_bytes()));
    }

    let exit_tab_id = tab_id.clone();
    let app_for_watch = app.clone();
    if kind == "claude" {
        app.state::<crate::cli::Cli>().starting(&tab_id);
    }
    // Decided before the spawn: Claude rewrites the file once it's up.
    let asks_for_trust = kind == "claude"
        && !qwen
        && crate::claude::config_file()
            .and_then(|f| std::fs::read_to_string(f).ok())
            .is_some_and(|config| crate::claude::asks_for_trust(&config, std::path::Path::new(&cwd)));
    let app_for_trust = asks_for_trust.then(|| (app.clone(), tab_id.clone()));
    ptys.spawn(
        tab_id.clone(),
        cmd,
        cols,
        rows,
        move |bytes| {
            let _ = on_data.send(InvokeResponseBody::Raw(bytes));
        },
        move || {
            app.state::<crate::cli::Cli>().observe(&exit_tab_id, crate::cli::Turn::Exited);
            let _ = app.emit("pty-exit", PtyExitPayload { tab_id: exit_tab_id });
        },
    )?;

    // No hook runs until the folder is trusted, so without this the session
    // would look idle while it waits for an answer. Only if it's still not up
    // a moment later: should Claude not ask after all, nothing flickers.
    if let Some((app, tab)) = app_for_trust {
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(3));
            if app.state::<crate::cli::Cli>().is_starting(&tab) {
                crate::hook_server::needs_person(&app, &tab, "Trust this folder?");
            }
        });
    }

    if let Some((root, existing)) = session_watch {
        spawn_session_id_watcher(app_for_watch, root, cwd, tab_id, existing);
    }
    Ok(())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EnvVar {
    name: String,
    /// Which file this name wins from: `dotenv` | `global` | `project` | `local`.
    source: &'static str,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EnvReport {
    vars: Vec<EnvVar>,
    refused: Vec<String>,
    unreadable: bool,
    /// Whether this folder contributes credentials of its own — what the
    /// sidebar glyph keys on. False when everything came from the global
    /// settings file, which applies to every folder equally.
    folder_scoped: bool,
}

/// Every credential a session opened in `dir` will hold, and which file each
/// one comes from — so a folder carrying credentials is readable at rest,
/// without opening a tab in it. See docs/features/env-loading.md.
///
/// Values are dropped here and never cross the IPC boundary; the frontend only
/// ever learns which names exist.
#[tauri::command(async)]
pub fn env_names(dir: String) -> EnvReport {
    let path = std::path::Path::new(&dir);
    let loaded = dotenv::load(path);
    let collected = env_sources::collect(path, loaded.as_ref());
    EnvReport {
        vars: collected
            .vars
            .iter()
            .map(|(name, source)| EnvVar { name: name.clone(), source: source.key() })
            .collect(),
        refused: collected.refused.clone(),
        unreadable: collected.dotenv_unreadable,
        folder_scoped: collected.has_folder_scoped(),
    }
}

/// Polls for the transcript file a freshly spawned Claude tab was assigned,
/// then emits `claude-session-resolved` so the frontend can persist it for
/// `--resume` on the next launch. Gives up silently after a while — the tab
/// just won't be resumable.
fn spawn_session_id_watcher(
    app: AppHandle,
    root: std::path::PathBuf,
    cwd: String,
    tab_id: String,
    existing: std::collections::HashSet<String>,
) {
    let spawned_at = std::time::SystemTime::now();
    std::thread::spawn(move || {
        for _ in 0..SESSION_ID_POLL_ATTEMPTS {
            std::thread::sleep(SESSION_ID_POLL_INTERVAL);
            if let Some(session_id) =
                crate::session_history::find_new_session(&root, &cwd, &existing, spawned_at)
            {
                let _ = app.emit(
                    "claude-session-resolved",
                    ClaudeSessionResolvedPayload { tab_id, session_id },
                );
                return;
            }
        }
    });
}

// Both commands below are `async` so their blocking call runs off the main
// thread: `write_all`/`resize` talk to the child process's own pipe, and a
// wedged child (e.g. two `claude` processes fighting over the same session's
// transcript file — see docs/features/vscode-handoff.md) can leave that pipe
// buffer full. On the main thread that would freeze the whole window, not
// just the one tab.
#[tauri::command(async)]
pub fn pty_write(ptys: State<'_, PtyManager>, tab_id: String, data: String) -> Result<(), String> {
    ptys.write(&tab_id, &data)
}

#[tauri::command(async)]
pub fn pty_resize(
    ptys: State<'_, PtyManager>,
    tab_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    ptys.resize(&tab_id, cols, rows)
}

#[tauri::command]
pub fn pty_busy(ptys: State<'_, PtyManager>, tab_id: String) -> bool {
    ptys.busy(&tab_id)
}

#[tauri::command]
pub fn pty_kill(ptys: State<'_, PtyManager>, tab_id: String) {
    ptys.kill(&tab_id);
}

#[tauri::command]
pub fn list_shells() -> Vec<ShellOption> {
    all_shell_options(Platform::current())
}

/// Hands a live session off to the VS Code Claude Code extension: opens/
/// focuses VS Code on `cwd`, then fires the extension's own `vscode://` deep
/// link to resume `session_id` there. Both tools read the same transcript
/// file (see `session_history::projects_root`), so there is nothing to copy —
/// this is purely "point the other app at what's already on disk". The
/// caller is expected to have already put the TMT tab to sleep so only one
/// `claude` process is appending to the transcript at a time.
#[tauri::command(async)]
pub fn open_in_vscode(app: AppHandle, cwd: String, session_id: String) -> Result<(), String> {
    use crate::editor::{code_command, session_uri};

    let (program, args) = code_command(Platform::current(), &cwd);
    let mut command = std::process::Command::new(&program);
    command.args(&args);
    if let Some(path) = login_shell_path() {
        command.env("PATH", path);
    }
    crate::namer::no_window(&mut command);
    command
        .spawn()
        .map_err(|_| "`code` not found on PATH — install the VS Code command line tool".to_string())?;

    // VS Code needs a moment to focus the window and activate the extension
    // before it can answer the deep link; firing immediately routes it to
    // whichever window last had focus, not the one we just opened.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        let _ = app.opener().open_url(session_uri(&session_id), None::<&str>);
    });

    Ok(())
}

#[tauri::command(async)]
pub fn list_sessions(project_dir: String) -> Result<Vec<SessionHistoryEntry>, String> {
    let root = projects_root().ok_or("could not resolve home directory")?;
    Ok(crate::session_history::list_sessions(&root, &project_dir))
}

#[tauri::command(async)]
pub fn delete_session(project_dir: String, session_id: String) -> Result<(), String> {
    let root = projects_root().ok_or("could not resolve home directory")?;
    crate::session_history::delete_session(&root, &project_dir, &session_id)
}

/// Full-text search across every transcript under ~/.claude/projects.
///
/// All projects, not just the open ones: the session you half-remember is
/// usually in a folder you closed months ago, which is exactly when search
/// beats scrolling. A flat scan — see `search_transcripts` for why there is no
/// index.
#[tauri::command(async)]
pub fn search_transcripts(
    query: String,
    limit: Option<usize>,
) -> Result<Vec<crate::session_history::TranscriptHit>, String> {
    let root = projects_root().ok_or("could not resolve home directory")?;
    Ok(crate::session_history::search_transcripts(
        &root,
        &query,
        limit.unwrap_or(60),
    ))
}

#[tauri::command(async)]
pub fn transcript_stamp(project_dir: String, session_id: String) -> Option<String> {
    crate::session_history::transcript_stamp(&projects_root()?, &project_dir, &session_id)
}

#[tauri::command(async)]
pub fn read_transcript(
    project_dir: String,
    session_id: String,
) -> Result<Vec<crate::session_history::TranscriptTurn>, String> {
    let root = projects_root().ok_or("could not resolve home directory")?;
    crate::session_history::read_transcript(&root, &project_dir, &session_id)
}

/// Copies a session's transcript out to `dest` so it can be handed to a
/// colleague on another machine — see docs/features/session-transfer.md.
#[tauri::command(async)]
pub fn export_session(project_dir: String, session_id: String, dest: String) -> Result<(), String> {
    let root = projects_root().ok_or("could not resolve home directory")?;
    crate::session_transfer::export_session(
        &root,
        &project_dir,
        &session_id,
        std::path::Path::new(&dest),
    )
}

/// Imports a received transcript file into `project_dir`'s store and returns the
/// session id to resume — see docs/features/session-transfer.md.
#[tauri::command(async)]
pub fn import_session(project_dir: String, src: String) -> Result<String, String> {
    let root = projects_root().ok_or("could not resolve home directory")?;
    crate::session_transfer::import_session(&root, &project_dir, std::path::Path::new(&src))
}

#[tauri::command(async)]
pub fn get_session_stats(
    project_dir: String,
) -> Result<Vec<crate::session_stats::SessionStat>, String> {
    let root = projects_root().ok_or("could not resolve home directory")?;
    Ok(crate::session_stats::read_session_stats(&root, &project_dir))
}

/// One session's tokens, tool counts and writes — the inspector's Activity.
/// `cwd` is the session's working directory, which is where Claude Code files
/// its transcript.
#[tauri::command(async)]
pub fn get_session_activity(
    cwd: String,
    session_id: String,
) -> Result<Option<crate::session_stats::SessionStat>, String> {
    let root = projects_root().ok_or("could not resolve home directory")?;
    Ok(crate::session_stats::read_session_stat(&root, &cwd, &session_id))
}

#[tauri::command]
pub async fn get_session_usage_stats() -> Result<crate::session_usage::SessionUsageStats, String> {
    let credentials = crate::session_usage::credentials_path().ok_or("could not resolve home directory")?;
    let config = crate::session_usage::config_path().ok_or("could not resolve home directory")?;
    Ok(crate::session_usage::session_usage_stats(&credentials, &config).await)
}

#[tauri::command]
pub fn home_dir() -> Result<String, String> {
    dirs::home_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .ok_or_else(|| "could not resolve home directory".to_string())
}

#[tauri::command(async)]
pub fn load_workspace() -> WorkspaceState {
    let Some(root) = workspace::config_dir() else {
        return WorkspaceState::default();
    };
    if let Some(legacy) = workspace::legacy_config_dir() {
        workspace::migrate_legacy_workspace(&root, &legacy);
    }
    workspace::load_workspace(&root)
}

#[tauri::command(async)]
pub fn save_workspace(state: WorkspaceState) -> Result<(), String> {
    let root = workspace::config_dir().ok_or("could not resolve config directory")?;
    workspace::save_workspace(&root, &state)
}

/// Creates (idempotently) this session's own scratch working directory —
/// the one ⌘N spawns Claude in when there's no project involved. See
/// docs/features/scratch-sessions.md.
#[tauri::command(async)]
pub fn create_scratch_dir(session_id: String) -> Result<String, String> {
    let home = dirs::home_dir().ok_or("could not resolve home directory")?;
    workspace::create_scratch_dir(&home, &session_id)
}

#[tauri::command(async)]
pub fn load_tasks() -> Vec<serde_json::Value> {
    let Some(root) = workspace::config_dir() else {
        return Vec::new();
    };
    crate::tasks::load_tasks(&root)
}

#[tauri::command(async)]
pub fn save_tasks(tasks: Vec<serde_json::Value>) -> Result<(), String> {
    let root = workspace::config_dir().ok_or("could not resolve config directory")?;
    crate::tasks::save_tasks(&root, &tasks)
}

#[tauri::command(async)]
pub fn load_settings() -> AppSettings {
    let Some(root) = workspace::config_dir() else {
        return AppSettings::default();
    };
    settings::load_settings(&root)
}

#[tauri::command(async)]
pub fn save_settings(settings: AppSettings) -> Result<(), String> {
    let root = workspace::config_dir().ok_or("could not resolve config directory")?;
    settings::save_settings(&root, &settings)
}

fn claude_settings_path() -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|h| h.join(".claude").join("settings.json"))
}

/// Git status of the repo `dir` is in; `None` outside a repo or without git.
#[tauri::command(async)]
pub fn git_status(dir: String) -> Option<crate::git::GitStatus> {
    crate::git::status(std::path::Path::new(&dir))
}

/// HEAD's full commit id — a session's starting point.
#[tauri::command(async)]
pub fn git_head(dir: String) -> Option<String> {
    crate::git::head_oid(std::path::Path::new(&dir))
}

/// Uncommitted changes, and the commits since `since`.
#[tauri::command(async)]
pub fn git_changes(dir: String, since: Option<String>) -> Option<crate::git::GitChanges> {
    crate::git::changes(std::path::Path::new(&dir), since.as_deref())
}

/// Recent commits across branches, for the branch graph.
#[tauri::command(async)]
pub fn git_graph(dir: String) -> Option<Vec<crate::git::GitCommit>> {
    crate::git::graph(std::path::Path::new(&dir), 120)
}

/// One file's diff, in a commit or in the working tree.
#[tauri::command(async)]
pub fn git_file_diff(dir: String, path: String, commit: Option<String>) -> Option<String> {
    crate::git::file_diff(std::path::Path::new(&dir), &path, commit.as_deref())
}

/// Saved Jira settings and the token behind their variable — or why there's
/// nothing to ask Jira with.
fn jira_config() -> Result<(AppSettings, Option<String>), String> {
    let root = workspace::config_dir().ok_or("could not resolve config directory")?;
    let s = settings::load_settings(&root);
    crate::jira::check_enabled(s.jira_enabled, &s.jira_base_url)?;
    let token = claude_settings_path().and_then(|p| crate::jira::resolve_token(&s.jira_token_var, &p)).map(|(t, _)| t);
    // A variable that's named but doesn't resolve would send an anonymous
    // request — a pointless 401 that then pauses every lookup for 5 minutes.
    if !s.jira_token_var.is_empty() && token.is_none() {
        return Err(format!("{} not found", s.jira_token_var));
    }
    Ok((s, token))
}

/// One Jira issue for the hover card. Reads the base URL and the token's
/// variable name from saved settings, so the token itself never crosses IPC.
#[tauri::command]
pub async fn jira_issue(key: String) -> Result<crate::jira::JiraIssue, String> {
    let (s, token) = jira_config()?;
    crate::jira::fetch_issue(&s.jira_base_url, token.as_deref(), &key).await
}

/// An issue's description and latest comment, for the My issues inspector.
#[tauri::command]
pub async fn jira_issue_detail(key: String) -> Result<crate::jira::JiraIssueDetail, String> {
    let (s, token) = jira_config()?;
    crate::jira::fetch_issue_detail(&s.jira_base_url, token.as_deref(), &key).await
}

/// Open issues assigned to whoever owns the token.
#[tauri::command]
pub async fn jira_my_issues() -> Result<Vec<crate::jira::JiraIssue>, String> {
    let (s, token) = jira_config()?;
    let token = token.ok_or("Set a token variable to see your issues")?;
    crate::jira::fetch_my_issues(&s.jira_base_url, &token).await
}

/// Where a token variable resolves from ("environment", "Keychain (claude-env)",
/// "~/.claude/settings.json"), or None — for Settings, never the value.
#[tauri::command(async)]
pub fn jira_token_found(var: String) -> Option<&'static str> {
    claude_settings_path().and_then(|p| crate::jira::resolve_token(&var, &p)).map(|(_, from)| from)
}

#[tauri::command(async)]
pub fn uninstall_hooks(cwd: String) -> Result<(), String> {
    hooks::uninstall_hooks(std::path::Path::new(&cwd))
}

#[tauri::command(async)]
pub fn list_dir(dir: String) -> Result<Vec<files::DirEntry>, String> {
    files::list_dir(std::path::Path::new(&dir))
}

#[tauri::command(async)]
pub fn read_file(path: String) -> Result<String, String> {
    files::read_text(std::path::Path::new(&path))
}

/// Raw bytes, not JSON: an image preview would otherwise cross IPC as an
/// array of numbers four times its size.
#[tauri::command(async)]
pub fn read_file_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    files::read_bytes(std::path::Path::new(&path)).map(tauri::ipc::Response::new)
}

#[tauri::command(async)]
pub fn stat_paths(cwd: String, paths: Vec<String>) -> Vec<Option<files::PathInfo>> {
    files::stat_paths(std::path::Path::new(&cwd), dirs::home_dir().as_deref(), &paths)
}

#[tauri::command(async)]
pub fn write_file(path: String, root: String, contents: String) -> Result<(), String> {
    files::write_text(std::path::Path::new(&path), std::path::Path::new(&root), &contents)
}

/// The Qwen servers from `~/.qwen/settings.json`, each checked for whether it
/// answers right now. Empty when Qwen Code isn't set up. See `qwen.rs`.
#[tauri::command]
pub async fn qwen_models() -> crate::qwen::QwenModels {
    crate::qwen::check(crate::qwen::parse(&crate::qwen::read_settings())).await
}

/// The same list, read from the file only: no server is asked, so it's
/// instant. For Settings › Providers, which doesn't need to know who's up.
#[tauri::command(async)]
pub fn qwen_model_list() -> Vec<crate::qwen::QwenModel> {
    crate::qwen::parse(&crate::qwen::read_settings()).models
}

/// The local servers in the Qwen list and what each is doing. See
/// docs/features/usage-meter.md.
#[tauri::command]
pub async fn local_servers() -> Vec<crate::qwen::LocalServer> {
    crate::qwen::local_servers().await
}

/// How full each session's context is, in tokens, from its transcript's last
/// answer. Sessions without a transcript yet are left out.
#[tauri::command(async)]
pub fn session_contexts(cli: State<'_, crate::cli::Cli>, tab_ids: Vec<String>) -> std::collections::HashMap<String, u64> {
    tab_ids
        .into_iter()
        .filter_map(|id| {
            let used = crate::session_stats::last_context(std::path::Path::new(&cli.transcript(&id)?))?;
            Some((id, used))
        })
        .collect()
}

/// A provider's catalog (OpenRouter's `/models`), kept for an hour. See
/// providers.rs.
#[tauri::command]
pub async fn provider_catalog(base_url: String) -> Result<Vec<crate::providers::CatalogModel>, String> {
    crate::providers::catalog(base_url.trim_end_matches('/')).await
}

/// The providers serving one model, to pin it to one of them.
#[tauri::command]
pub async fn provider_endpoints(base_url: String, id: String) -> Result<Vec<crate::providers::Endpoint>, String> {
    crate::providers::endpoints(base_url.trim_end_matches('/'), &id).await
}

/// Where the key behind `env_key` comes from, its mask, and what it may still
/// spend. The key itself never leaves the backend.
#[tauri::command]
pub async fn provider_key_status(env_key: String, base_url: String) -> Result<serde_json::Value, String> {
    if !crate::providers::valid_env_key(&env_key) {
        return Err(format!("{env_key} isn't a variable name"));
    }
    let found = crate::qwen::key_with_source(&crate::qwen::read_settings(), &env_key);
    let Some((key, source)) = found else {
        return Ok(serde_json::json!({ "source": null, "mask": null, "limits": null }));
    };
    let limits = crate::providers::key_limits(base_url.trim_end_matches('/'), &key).await;
    Ok(serde_json::json!({ "source": source, "mask": crate::providers::mask(&key), "limits": limits }))
}

#[tauri::command(async)]
pub fn provider_key_set(env_key: String, key: String) -> Result<(), String> {
    crate::providers::key_set(&env_key, &key)
}

#[tauri::command(async)]
pub fn provider_key_delete(env_key: String) -> Result<(), String> {
    crate::providers::key_delete(&env_key)
}

#[tauri::command(async)]
pub fn provider_add_model(id: String, name: String, base_url: String, env_key: String) -> Result<(), String> {
    if !crate::providers::valid_env_key(&env_key) {
        return Err(format!("{env_key} isn't a variable name"));
    }
    crate::qwen::add_user_model(&id, &name, base_url.trim_end_matches('/'), &env_key)
}

#[tauri::command(async)]
pub fn provider_remove_model(id: String) -> Result<(), String> {
    crate::qwen::remove_user_model(&id)
}

/// The `tmt ask` calls one session made (every session's, without `tab_id`),
/// newest first, and what agents spent today in all.
#[tauri::command(async)]
pub fn provider_calls(tab_id: Option<String>) -> serde_json::Value {
    let calls = dirs::home_dir().map(|h| crate::providers::calls(&crate::providers::ledger_path(&h))).unwrap_or_default();
    let spent = crate::providers::spent_on(&calls, crate::providers::today());
    let mine: Vec<_> = calls.into_iter().rev().filter(|c| tab_id.as_ref().is_none_or(|t| &c.session == t)).take(50).collect();
    serde_json::json!({ "calls": mine, "spentToday": spent })
}

/// A worktree on a branch of its own for a new session in `repo`. See
/// `worktree.rs`.
#[tauri::command(async)]
pub fn create_worktree(repo: String, name: String) -> Result<crate::worktree::Worktree, String> {
    let home = dirs::home_dir().ok_or("no home directory")?;
    crate::worktree::create(&home, std::path::Path::new(&repo), &name)
}

/// Removes a session's worktree and branch; with `force` false, only when
/// nothing would be lost (otherwise answers `hasWork` and touches nothing).
#[tauri::command(async)]
pub fn remove_worktree(repo: String, path: String, branch: String, force: bool) -> Result<crate::worktree::Removed, String> {
    crate::worktree::remove(std::path::Path::new(&repo), &crate::worktree::Worktree { path, branch }, force)
}

/// Whether a session has anything to resume — see `Cli::has_transcript`.
/// Asked before a session is put to sleep.
#[tauri::command(async)]
pub fn has_transcript(cli: State<'_, crate::cli::Cli>, tab_id: String) -> bool {
    cli.has_transcript(&tab_id)
}

/// Whether agents may use the app through `tmt` — read from disk, so turning
/// it off in Settings holds for sessions already running.
pub(crate) fn agent_control() -> bool {
    workspace::config_dir().is_none_or(|dir| crate::settings::load_settings(&dir).agent_control)
}

/// The frontend's answer to a `tmt` request: the session it opened, the list
/// it asked for, or an error. See cli.rs.
#[tauri::command]
pub fn cli_reply(cli: State<'_, crate::cli::Cli>, request_id: String, reply: serde_json::Value) {
    cli.finish_start(&request_id, reply);
}

/// Where a session's transcript is: the path its hooks reported this run,
/// else where its agent keeps it (a session restored but not yet resumed).
pub(crate) fn recap_transcript(cli: &crate::cli::Cli, tab_id: &str, agent: &str, cwd: &str, session_id: &str) -> Option<std::path::PathBuf> {
    if !crate::recap::valid_session_id(session_id) {
        return None;
    }
    if let Some(path) = cli.transcript(tab_id) {
        return Some(path.into());
    }
    let home = dirs::home_dir()?;
    let claude_root = crate::session_history::projects_root()?;
    Some(crate::recap::transcript_path(agent, cwd, session_id, &claude_root, &home.join(".qwen").join("projects")))
}

pub(crate) fn recap_dir() -> Option<std::path::PathBuf> {
    workspace::config_dir().map(|d| d.join("recaps"))
}

/// A session's stored recap, Claude Code's own away summary and how many
/// turns it has. Reads only the disk. See docs/features/recap.md.
#[tauri::command(async)]
pub fn session_recap(
    cli: State<'_, crate::cli::Cli>, tab_id: String, agent: String, cwd: String, session_id: String,
) -> serde_json::Value {
    let text = recap_transcript(&cli, &tab_id, &agent, &cwd, &session_id)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .unwrap_or_default();
    let recap = recap_dir()
        .filter(|_| crate::recap::valid_session_id(&session_id))
        .and_then(|d| crate::recap::load(&d, &session_id));
    let (turns, away) = crate::recap::scan(&text);
    serde_json::json!({ "recap": recap, "away": away, "turns": turns })
}

/// A fresh recap from `model` — the stored one plus the turns after it, or
/// the whole session when `full` — saved and returned. `explain` asks for an
/// explained one.
#[tauri::command]
pub async fn refresh_recap(
    cli: State<'_, crate::cli::Cli>, tab_id: String, agent: String, cwd: String, session_id: String, model: String, full: bool,
    language: String, explain: bool,
) -> Result<crate::recap::Recap, String> {
    let path = recap_transcript(&cli, &tab_id, &agent, &cwd, &session_id).ok_or("no transcript for this session")?;
    let text = tokio::fs::read_to_string(&path).await.map_err(|e| format!("{}: {e}", path.display()))?;
    let turns = crate::recap::turns(&text);
    let dir = recap_dir().ok_or("could not resolve config directory")?;
    let previous = crate::recap::load(&dir, &session_id);
    let prompt = crate::recap::build_prompt(previous.as_ref(), &turns, full, &language, explain);
    let (raw, label) = crate::recap_model::complete(&model, prompt).await?;
    let at = unix_now();
    let recap = crate::recap::parse_recap(&raw, turns.len(), &label, &at, explain).ok_or_else(|| format!("{label} didn't answer with a recap"))?;
    crate::recap::save(&dir, &session_id, &recap).map_err(|e| e.to_string())?;
    Ok(recap)
}

/// The first message of a new session continuing one topic of this session's
/// recap — a brief for the new agent, written by `model` from the topic and
/// its turns. See docs/features/recap.md.
#[tauri::command]
pub async fn topic_brief(
    cli: State<'_, crate::cli::Cli>, tab_id: String, agent: String, cwd: String, session_id: String, model: String, language: String, topic: crate::recap::Topic,
) -> Result<String, String> {
    let recap = recap_dir()
        .filter(|_| crate::recap::valid_session_id(&session_id))
        .and_then(|d| crate::recap::load(&d, &session_id))
        .ok_or("no recap yet — open Recap first")?;
    let path = recap_transcript(&cli, &tab_id, &agent, &cwd, &session_id).ok_or("no transcript for this session")?;
    let text = tokio::fs::read_to_string(&path).await.map_err(|e| format!("{}: {e}", path.display()))?;
    let turns = crate::recap::turns(&text);
    let prompt = crate::recap::brief_prompt(&recap, &topic, &turns, &language);
    let (raw, label) = crate::recap_model::complete(&model, prompt).await?;
    let brief = unfence(&raw).trim().to_string();
    if brief.is_empty() {
        return Err(format!("{label} wrote no brief"));
    }
    Ok(brief + &crate::recap::brief_footer(&path, &topic))
}

/// The model's answer as text to paste: a brief wrapped in ``` fences (with
/// a line of chat before it, sometimes) is the model's habit, not content —
/// take the first fenced block; with no fence, the whole answer.
pub(crate) fn unfence(text: &str) -> &str {
    let text = text.trim();
    let Some((_, rest)) = text.split_once("```") else { return text };
    let (_, body) = rest.split_once('\n').unwrap_or((rest, ""));
    body.split_once("```").map_or(body, |(inside, _)| inside).trim()
}

/// Seconds since the epoch, as text: when a recap was written.
fn unix_now() -> String {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs().to_string()).unwrap_or_default()
}
