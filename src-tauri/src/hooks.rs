//! Installs Claude Code's own lifecycle hooks (SessionStart, PreToolUse,
//! PostToolUse, Stop, StopFailure, Notification, SessionEnd, UserPromptSubmit) into a project's
//! `.claude/settings.local.json`, pointing them back at this same executable
//! invoked with `--too-many-terminals-hook <event>`. That invocation runs
//! [`run_hook_client`] instead of launching the GUI — it reads the hook's
//! stdin JSON, forwards a small message over the hook pipe (see
//! `hook_server.rs`), and exits. No bundled Node.js runtime needed.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

/// (Claude Code hook name, argument we pass ourselves via `--too-many-terminals-hook`).
/// The third field is the hook's tool matcher: PostToolUse only listens to the
/// tools that can write outside the machine (see `activity::write_label`), so
/// a Read or Grep doesn't spawn a hook process for nothing.
type HookEvents = [(&'static str, &'static str, &'static str); 8];

const HOOK_EVENTS: HookEvents = [
    ("SessionStart", "session-start", ""),
    ("UserPromptSubmit", "prompt-submit", ""),
    ("PreToolUse", "pre-tool-use", ""),
    ("PostToolUse", "post-tool-use", "Bash|PowerShell|mcp__.*"),
    ("Stop", "stop", ""),
    // Fires instead of Stop when a turn ends on an API error (rate limit,
    // a local server out of RAM…). Without it the row stays "working".
    ("StopFailure", "stop-failure", ""),
    ("Notification", "notification", ""),
    ("SessionEnd", "session-end", ""),
];

/// Qwen Code takes the same eight events under the same names; only its tool
/// names differ, so PostToolUse listens to its shell tool instead of Bash.
const QWEN_HOOK_EVENTS: HookEvents = [
    ("SessionStart", "session-start", ""),
    ("UserPromptSubmit", "prompt-submit", ""),
    ("PreToolUse", "pre-tool-use", ""),
    ("PostToolUse", "post-tool-use", "run_shell_command|mcp__.*"),
    ("Stop", "stop", ""),
    ("StopFailure", "stop-failure", ""),
    ("Notification", "notification", ""),
    ("SessionEnd", "session-end", ""),
];

/// Substring that marks a hook command entry as ours, regardless of where the
/// executable is installed — lets us find-and-replace our own entries without
/// disturbing hooks the user configured themselves.
const HOOK_MARKER: &str = "--too-many-terminals-hook";

/// Marker used before the app was renamed to Too Many Terminals. Still
/// recognized as ours so re-registration strips stale entries left in
/// projects instrumented by an older build.
const LEGACY_HOOK_MARKER: &str = "--claude-terminal-hook";

/// Hook scripts installed by the old Electron-based ClaudeTerminal app as
/// `node "<bundle>/hooks/on-<event>.js"`. Once that app is uninstalled or
/// replaced, the scripts no longer exist and every Claude session spams
/// MODULE_NOT_FOUND errors, so stale entries must be stripped on re-merge.
const LEGACY_NODE_HOOK_SCRIPTS: [&str; 6] = [
    "on-session-start.js",
    "on-prompt-submit.js",
    "on-tool-use.js",
    "on-stop.js",
    "on-notification.js",
    "on-session-end.js",
];

fn is_legacy_node_hook(command: &str) -> bool {
    command.starts_with("node \"")
        && LEGACY_NODE_HOOK_SCRIPTS.iter().any(|script| {
            command.ends_with(&format!("/hooks/{script}\""))
                || command.ends_with(&format!("\\hooks\\{script}\""))
        })
}

fn settings_path(cwd: &Path) -> PathBuf {
    cwd.join(".claude").join("settings.local.json")
}

fn build_hook_command(exe: &str, event_arg: &str) -> String {
    format!("\"{exe}\" {HOOK_MARKER} {event_arg}")
}

/// Qwen Code on Windows runs a hook as `cmd.exe /d /s /c <command>` through
/// Node, which escapes the command's own quotes as `\"` — cmd then can't find
/// `\"C:\…exe\"` and every hook fails without a word. So the exe goes in
/// unquoted; a path with spaces is first made space-free (`qwen_exe_path`),
/// and only quoted if it still has one.
fn build_qwen_hook_command(exe: &str, event_arg: &str) -> String {
    if exe.contains(' ') {
        build_hook_command(exe, event_arg)
    } else {
        format!("{exe} {HOOK_MARKER} {event_arg}")
    }
}

/// The exe path for Qwen's hook commands: the Windows short (8.3) form when
/// the path has a space, as in `…\Too Many Terminals\…`. Elsewhere, or when
/// the volume has no short names, the path as it is.
pub fn qwen_exe_path(exe: &str) -> String {
    #[cfg(windows)]
    if exe.contains(' ') {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetShortPathNameW(long: *const u16, short: *mut u16, len: u32) -> u32;
        }
        let wide: Vec<u16> = exe.encode_utf16().chain(Some(0)).collect();
        let mut buf = vec![0u16; 1024];
        // SAFETY: `wide` is NUL-terminated; `buf` is as long as we say.
        let n = unsafe { GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) };
        if n > 0 && (n as usize) < buf.len() {
            return String::from_utf16_lossy(&buf[..n as usize]);
        }
    }
    exe.to_string()
}

fn is_our_hook(command: &str) -> bool {
    command.contains(HOOK_MARKER)
        || command.contains(LEGACY_HOOK_MARKER)
        || is_legacy_node_hook(command)
}

fn is_our_group(group: &Value) -> bool {
    group
        .get("hooks")
        .and_then(Value::as_array)
        .is_some_and(|hooks| {
            !hooks.is_empty()
                && hooks.iter().all(|h| {
                    h.get("command")
                        .and_then(Value::as_str)
                        .is_some_and(is_our_hook)
                })
        })
}

/// Merges our hook entries into an existing (possibly empty) settings JSON
/// value: drops any previous entries we authored for each event (so re-runs
/// don't duplicate), keeps anything the user configured themselves, appends
/// our fresh entry, and leaves unrelated top-level keys untouched.
pub fn merge_settings(existing: Value, exe: &str) -> Value {
    merge_events(existing, exe, &HOOK_EVENTS, build_hook_command)
}

fn merge_events(
    existing: Value,
    exe: &str,
    events: &HookEvents,
    command: fn(&str, &str) -> String,
) -> Value {
    let mut root = match existing {
        Value::Object(map) => map,
        _ => serde_json::Map::new(),
    };
    let hooks = root
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .map(std::mem::take)
        .unwrap_or_default();
    let mut hooks = hooks;

    for &(event_name, event_arg, matcher) in events {
        let mut entries = hooks
            .get(event_name)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        entries.retain(|group| !is_our_group(group));
        entries.push(json!({
            "matcher": matcher,
            "hooks": [{
                "type": "command",
                "command": command(exe, event_arg),
                "timeout": 10
            }]
        }));
        hooks.insert(event_name.to_string(), Value::Array(entries));
    }

    root.insert("hooks".to_string(), Value::Object(hooks));
    Value::Object(root)
}

/// Inverse of [`merge_settings`]: strips our entries, drops now-empty event
/// arrays, and drops the `hooks` key entirely if nothing else is left in it.
pub fn remove_our_hooks(existing: Value) -> Value {
    let Value::Object(mut root) = existing else {
        return existing;
    };
    if let Some(Value::Object(mut hooks)) = root.remove("hooks") {
        for (event_name, _, _) in HOOK_EVENTS {
            if let Some(Value::Array(entries)) = hooks.get_mut(event_name) {
                entries.retain(|group| !is_our_group(group));
            }
        }
        hooks.retain(|_, v| !v.as_array().is_some_and(Vec::is_empty));
        if !hooks.is_empty() {
            root.insert("hooks".to_string(), Value::Object(hooks));
        }
    }
    Value::Object(root)
}

/// Writes/merges the hook entries for a project directory. Called every time
/// a Claude tab is spawned there. Skips the write when the merged content is
/// byte-identical to what's on disk (the usual case — the hook command only
/// embeds the exe path; the per-launch pipe path travels via env vars):
/// rewriting on every spawn re-triggers any file watcher running in that
/// project (vite, webpack, etc.), and if the project's dev tooling reloads a
/// page that respawns tabs, that becomes an infinite spawn loop. Returns
/// whether the file was written.
pub fn install_hooks(cwd: &Path, exe: &str) -> Result<bool, String> {
    let path = settings_path(cwd);
    let existing_raw = fs::read_to_string(&path).ok();
    let existing = existing_raw
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_else(|| json!({}));
    let updated = merge_settings(existing, exe);
    let json = serde_json::to_string_pretty(&updated).map_err(|e| e.to_string())?;
    if existing_raw.as_deref() == Some(json.as_str()) {
        return Ok(false);
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Merges our hooks into Qwen Code's *user* settings (`~/.qwen/settings.json`),
/// once per app launch. User level rather than per project: Qwen runs a
/// project's own hooks only in a trusted folder, while the user's apply
/// everywhere. They fire for every `qwen` run, ours or not — outside this app
/// the hook client finds no tab id and exits at once.
///
/// Unlike the Claude file, this one is the user's own and full of their
/// settings: if it doesn't parse, it is left alone rather than replaced, and
/// nothing is created when Qwen Code isn't installed (no `~/.qwen`).
pub fn install_qwen_hooks(qwen_dir: &Path, exe: &str) -> Result<bool, String> {
    if !qwen_dir.is_dir() {
        return Ok(false);
    }
    let path = qwen_dir.join("settings.json");
    let existing_raw = fs::read_to_string(&path).ok();
    let existing = match existing_raw.as_deref() {
        Some(raw) => serde_json::from_str(raw).map_err(|e| format!("{}: {e}", path.display()))?,
        None => json!({}),
    };
    let updated = merge_events(existing, exe, &QWEN_HOOK_EVENTS, build_qwen_hook_command);
    let json = serde_json::to_string_pretty(&updated).map_err(|e| e.to_string())?;
    if existing_raw.as_deref().map(str::trim_end) == Some(json.as_str()) {
        return Ok(false);
    }
    fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Removes just our hook entries from a project's settings, deleting the file
/// if nothing else was in it. No-ops if the file doesn't exist.
pub fn uninstall_hooks(cwd: &Path) -> Result<(), String> {
    let path = settings_path(cwd);
    let Ok(raw) = fs::read_to_string(&path) else {
        return Ok(());
    };
    let Ok(existing) = serde_json::from_str::<Value>(&raw) else {
        return Ok(());
    };
    let updated = remove_our_hooks(existing);
    if updated.as_object().is_some_and(serde_json::Map::is_empty) {
        fs::remove_file(&path).map_err(|e| e.to_string())
    } else {
        let json = serde_json::to_string_pretty(&updated).map_err(|e| e.to_string())?;
        fs::write(&path, json).map_err(|e| e.to_string())
    }
}

/// Longest a tool summary is allowed to run before truncation — this ends up
/// as sidebar chrome, not a log, so it stays a glance, not a transcript.
const SUMMARY_MAX_CHARS: usize = 40;

fn truncate(s: &str, max: usize) -> String {
    let mut out: String = s.chars().take(max).collect();
    if s.chars().count() > max {
        out.push('…');
    }
    out
}

fn basename(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// A short "what Claude is doing right now" label from a PreToolUse payload —
/// the sidebar's activity caption. `tool_input`'s shape is tool-specific, so
/// this only reaches into the couple of fields worth showing (a file path, a
/// command, a search pattern); anything it doesn't recognize — including
/// every MCP tool — falls back to the bare tool name, which is still more
/// than a bare spinner says. Deliberately shows a path/command *prefix*, not
/// full arguments, for the same reason env var values never reach the UI
/// (see `envTooltip` on the frontend): this is glanceable chrome, not a log.
///
/// Covers Qwen Code's tool names too (`read_file`, `run_shell_command`…), and
/// its `tool_call` wrapper — a deferred tool invoked by name — is unwrapped to
/// the tool it calls.
fn tool_summary(payload: &Value) -> Option<String> {
    let mut tool_name = payload.get("tool_name").and_then(Value::as_str)?;
    let mut input = payload.get("tool_input");
    if tool_name == "tool_call" {
        if let Some(inner) = input.and_then(|i| i.get("name")).and_then(Value::as_str) {
            tool_name = inner;
            input = input.and_then(|i| i.get("arguments"));
        }
    }
    let field = |name: &str| input.and_then(|i| i.get(name)).and_then(Value::as_str);

    let summary = match tool_name {
        "Read" | "read_file" | "read_many_files" => field("file_path").map(|p| format!("reading {}", basename(p))),
        "Write" | "write_file" => field("file_path").map(|p| format!("writing {}", basename(p))),
        "Edit" | "NotebookEdit" | "edit" => field("file_path").map(|p| format!("editing {}", basename(p))),
        "Bash" | "BashOutput" | "run_shell_command" => field("command").map(|c| format!("running {}", truncate(c, 28))),
        "Grep" | "grep_search" => field("pattern").map(|p| format!("searching for {}", truncate(p, 22))),
        "Glob" | "glob" | "list_directory" => Some("finding files".to_string()),
        "WebFetch" | "WebSearch" | "web_fetch" | "web_search" => Some("browsing the web".to_string()),
        "TodoWrite" | "todo_write" => Some("updating the task list".to_string()),
        "Task" | "agent" => Some(
            field("description")
                .map(|d| truncate(d, 30))
                .unwrap_or_else(|| "delegating to an agent".to_string()),
        ),
        // Everything else — KillShell, ExitPlanMode, every MCP tool — the raw
        // name is the best available summary.
        other => Some(other.to_string()),
    };
    summary.map(|s| truncate(&s, SUMMARY_MAX_CHARS))
}

/// Flag file marking a tab as already auto-named, so later prompts in the
/// same session don't trigger another rename. Both the hook client (which
/// checks it) and the running app (which clears it on `/clear`, or
/// pre-creates it for resumed tabs) compute this path independently from
/// `std::env::temp_dir()` — no env var needed to share it, since the hook
/// client inherits the same TMP/TMPDIR as its parent.
pub fn naming_flag_path(tab_id: &str) -> PathBuf {
    std::env::temp_dir().join(format!("too-many-terminals-named-{tab_id}"))
}

pub fn mark_named(tab_id: &str) {
    let _ = fs::write(naming_flag_path(tab_id), "");
}

pub fn reset_naming_flag(tab_id: &str) {
    let _ = fs::remove_file(naming_flag_path(tab_id));
}

/// Entry point when this executable is invoked as a Claude Code hook command
/// (see `install_hooks`) instead of launching the GUI. Reads the hook's own
/// stdin JSON payload, forwards a small message over the hook pipe, and
/// returns — mirrors the original Node `on-*.js` + `pipe-send.js` scripts,
/// minus the Node dependency. Silently does nothing if required env vars are
/// missing (i.e. `claude` was invoked outside this app) or the pipe is
/// unreachable — hook failures must never block the user's Claude session.
pub fn run_hook_client(event_arg: &str) {
    let Ok(tab_id) = std::env::var("TOO_MANY_TERMINALS_TAB_ID") else {
        return;
    };
    let Ok(pipe) = std::env::var("TOO_MANY_TERMINALS_PIPE") else {
        return;
    };

    let mut stdin_json = String::new();
    let _ = std::io::stdin().read_to_string(&mut stdin_json);
    let payload: Value = serde_json::from_str(&stdin_json).unwrap_or(Value::Null);

    // `TMT` is set only while agents may use the app (Settings › Sessions).
    if event_arg == "session-start" && std::env::var_os("TMT").is_some() {
        println!("{}", session_context());
    }

    let message = match event_arg {
        "session-start" => Some(json!({
            "tabId": tab_id,
            "event": "tab:ready",
            "data": json!({
                "sessionId": payload.get("session_id").and_then(Value::as_str),
                "source": payload.get("source").and_then(Value::as_str),
                "transcriptPath": payload.get("transcript_path").and_then(Value::as_str),
            }).to_string(),
        })),
        "pre-tool-use" => Some(json!({
            "tabId": tab_id,
            "event": "tab:status:working",
            "data": tool_summary(&payload),
        })),
        // Only successful calls reach PostToolUse, so this counts writes that
        // happened, not ones you denied. Anything that isn't a write sends nothing.
        "post-tool-use" => {
            write_from_payload(&payload).map(|label| json!({ "tabId": tab_id, "event": "tab:write", "data": label }))
        }
        // `data` names the background tasks still running ("1 shell · 2
        // agents"): the turn is over, the work isn't. Null when none are.
        "stop" => Some(json!({ "tabId": tab_id, "event": "tab:status:idle", "data": watching_detail(&payload) })),
        // The turn ended on an API error and the agent waits for a retry:
        // that's waiting on you, with the error as the question — unless it's
        // a rate or usage limit, which nothing you type lifts before it resets.
        "stop-failure" => {
            let limited = is_limit(&payload) && settings().limited_status;
            let event = if limited { "tab:status:limited" } else { "tab:status:input" };
            Some(json!({ "tabId": tab_id, "event": event, "data": stop_failure_text(&payload) }))
        }
        // Forward the Notification's `message` so the server can tell a real
        // permission/input request from Claude Code's idle "waiting for your
        // input" nudge (fired ~60s after a turn ends, even when nothing was
        // asked). See `route_message`.
        "notification" => {
            if !asks_for_input(&payload) {
                return;
            }
            Some(json!({
                "tabId": tab_id,
                "event": "tab:status:input",
                "data": payload.get("message").and_then(Value::as_str),
            }))
        }
        "session-end" => Some(json!({ "tabId": tab_id, "event": "tab:closed", "data": null })),
        "prompt-submit" => {
            // Every prompt starts a turn — what `tmt wait` waits out.
            send_line(&pipe, &json!({ "tabId": tab_id, "event": "tab:prompt", "data": null }).to_string());
            if naming_flag_path(&tab_id).exists() {
                return;
            }
            let prompt = payload
                .get("user_prompt")
                .or_else(|| payload.get("prompt"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let truncated: String = crate::cli::without_agent_note(prompt).chars().take(500).collect();
            if truncated.trim().is_empty() {
                return;
            }
            mark_named(&tab_id);
            Some(json!({ "tabId": tab_id, "event": "tab:generate-name", "data": truncated }))
        }
        _ => None,
    };

    if let Some(message) = message {
        send_line(&pipe, &message.to_string());
    }
}

/// What the SessionStart hook answers: the guide to `tmt`, added to the
/// agent's context. It fires again after a compaction and `/clear`, so the
/// agent still knows about the app then.
fn session_context() -> Value {
    let providers = crate::workspace::config_dir().map(|d| crate::settings::load_settings(&d).providers).unwrap_or_default();
    json!({ "hookSpecificOutput": { "hookEventName": "SessionStart", "additionalContext": crate::cli::guide(&providers) } })
}

/// Whether a Notification is the agent asking for something. Both Claude
/// Code and Qwen Code tag it with `notification_type`; only a permission
/// prompt or an elicitation asks — `idle_prompt` is the after-turn nudge and
/// `auth_success` (Qwen, on every start) is news, not a question. Untagged
/// ones go through, and `route_message` still screens the idle nudge by its
/// text for Claude Code versions that don't tag it.
fn asks_for_input(payload: &Value) -> bool {
    match payload.get("notification_type").and_then(Value::as_str) {
        Some(kind) => matches!(kind, "permission_prompt" | "elicitation_dialog"),
        None => true,
    }
}

fn settings() -> crate::settings::AppSettings {
    crate::workspace::config_dir().map(|d| crate::settings::load_settings(&d)).unwrap_or_default()
}

/// Whether a StopFailure is a rate or usage limit. `rate_limit` is the error
/// type; the 5-hour and weekly caps say "You've reached your … limit".
fn is_limit(payload: &Value) -> bool {
    let field = |k| payload.get(k).and_then(Value::as_str).unwrap_or_default().to_lowercase();
    field("error").contains("rate_limit") || field("error_details").contains("reached your")
}

/// The background tasks a Stop leaves running, as words — `None` when there
/// are none or the setting is off.
fn watching_detail(payload: &Value) -> Option<String> {
    if !settings().watching_status {
        return None;
    }
    let text = fs::read_to_string(payload.get("transcript_path")?.as_str()?).ok()?;
    let (shells, agents) = open_background(&text);
    background_label(shells, agents)
}

fn background_label(shells: usize, agents: usize) -> Option<String> {
    let count = |n: usize, one: &str| match n {
        0 => None,
        1 => Some(format!("1 {one}")),
        n => Some(format!("{n} {one}s")),
    };
    let parts: Vec<String> = [count(shells, "shell"), count(agents, "agent")].into_iter().flatten().collect();
    (!parts.is_empty()).then(|| parts.join(" · "))
}

/// Background tasks a Claude Code transcript leaves running: (shells,
/// agents). A launch is the tool result's id — `backgroundTaskId` for a Bash
/// run in the background, `taskId` + `timeoutMs` for a Monitor, `agentId` with
/// status `async_launched` for an agent. A `<task-notification>` with a final
/// `<status>` closes every `<task-id>` it names (one notice can close several,
/// e.g. the shells a previous process left behind); a notice without a status
/// is a Monitor event, and the task goes on. `TaskStop` / `KillShell` close too.
/// Notices are read off the raw line: the same text sits in a string, a text
/// block or an attachment's `prompt`, depending on how it was delivered.
pub(crate) fn open_background(transcript: &str) -> (usize, usize) {
    use std::collections::HashSet;
    const MARKS: [&str; 6] = ["backgroundTaskId", "async_launched", "timeoutMs", "<task-notification>", "TaskStop", "KillShell"];
    let (mut shells, mut agents, mut closed) = (HashSet::new(), HashSet::new(), HashSet::new());
    for line in transcript.lines() {
        // Most lines are none of these: skip them without parsing.
        if !MARKS.iter().any(|m| line.contains(m)) {
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(line) else { continue };
        let result = &record["toolUseResult"];
        let id = |k: &str| result.get(k).and_then(Value::as_str).map(str::to_string);
        if let Some(task) = id("backgroundTaskId") {
            shells.insert(task);
        }
        if let (Some(task), true) = (id("taskId"), result.get("timeoutMs").is_some()) {
            shells.insert(task);
        }
        if let (Some(agent), Some("async_launched")) = (id("agentId"), result.get("status").and_then(Value::as_str)) {
            agents.insert(agent);
        }
        let content = &record["message"]["content"];
        if let Some(blocks) = content.as_array() {
            for block in blocks {
                let input = &block["input"];
                match block["name"].as_str() {
                    Some("TaskStop") => closed.extend(input["task_id"].as_str().map(str::to_string)),
                    Some("KillShell") => closed.extend(input["shell_id"].as_str().map(str::to_string)),
                    _ => {}
                }
            }
        }
        // A notice is written where it was delivered — a user message, a
        // `queued_command` attachment mid-turn, a `queue-operation` while it
        // waited — and any of them means the task has ended. The agent's own
        // words may quote one; those don't count.
        if record["type"].as_str() == Some("assistant") {
            continue;
        }
        for notice in line.split("<task-notification>").skip(1) {
            let notice = notice.split("</task-notification>").next().unwrap_or_default();
            if !has_final_status(notice) {
                continue;
            }
            for part in notice.split("<task-id>").skip(1) {
                closed.extend(part.split("</task-id>").next().map(str::to_string));
            }
        }
    }
    let open = |ids: &HashSet<String>| ids.iter().filter(|id| !closed.contains(*id)).count();
    (open(&shells), open(&agents))
}

/// A notice's `<status>` is final unless it says the task is still running.
fn has_final_status(text: &str) -> bool {
    text.split("<status>")
        .nth(1)
        .and_then(|rest| rest.split("</status>").next())
        .is_some_and(|status| status.trim() != "running")
}

/// What a StopFailure says: `error_details` (the server's own words, e.g.
/// "RAM low (630 MiB free < 1024 MiB guard)…"), else the `error` type.
fn stop_failure_text(payload: &Value) -> String {
    let field = |k| payload.get(k).and_then(Value::as_str).filter(|s| !s.trim().is_empty());
    let why = field("error_details").or_else(|| field("error")).unwrap_or("unknown");
    format!("API error: {}", why.chars().take(200).collect::<String>())
}

#[cfg(windows)]
fn send_line(pipe: &str, message: &str) {
    use std::io::Write;
    // A Windows named pipe path opens like a regular file for a one-shot
    // client write (no separate networking API needed).
    if let Ok(mut f) = fs::OpenOptions::new().write(true).open(pipe) {
        let _ = writeln!(f, "{message}");
    }
}

#[cfg(not(windows))]
fn send_line(pipe: &str, message: &str) {
    use std::io::Write;
    use std::os::unix::net::UnixStream;
    if let Ok(mut stream) = UnixStream::connect(pipe) {
        let _ = writeln!(stream, "{message}");
    }
}

/// The write a PostToolUse payload reports, if any. A subagent's calls are
/// left out (`agent_id` is set when the hook fires inside one): they aren't in
/// the session's own transcript, so the inspector's Activity list — which reads
/// that transcript — couldn't show what the badge counted.
fn write_from_payload(payload: &Value) -> Option<String> {
    if payload.get("agent_id").is_some_and(|v| !v.is_null()) {
        return None;
    }
    let tool_name = payload.get("tool_name").and_then(Value::as_str).unwrap_or("");
    crate::activity::write_label(tool_name, payload.get("tool_input"))
}

#[cfg(test)]
mod session_context_tests {
    #[test]
    fn the_guide_fits_what_a_hook_may_add() {
        let out = super::session_context();
        let text = out["hookSpecificOutput"]["additionalContext"].as_str().unwrap();
        assert!(text.contains("tmt todo add"));
        // Claude Code puts anything over 10,000 characters in a file instead.
        assert!(text.len() < 3000, "{} bytes in every session's context", text.len());
    }
}

#[cfg(test)]
mod tool_summary_tests {
    use super::tool_summary;
    use serde_json::json;

    #[test]
    fn qwen_tools_read_like_claude_ones() {
        let summary = |name: &str, input: serde_json::Value| tool_summary(&json!({ "tool_name": name, "tool_input": input }));
        assert_eq!(summary("read_file", json!({ "file_path": "C:\\a\\hooks.rs" })).as_deref(), Some("reading hooks.rs"));
        assert_eq!(summary("edit", json!({ "file_path": "/a/tabs.ts" })).as_deref(), Some("editing tabs.ts"));
        assert_eq!(summary("run_shell_command", json!({ "command": "pnpm test" })).as_deref(), Some("running pnpm test"));
        assert_eq!(summary("grep_search", json!({ "pattern": "TODO" })).as_deref(), Some("searching for TODO"));
    }

    #[test]
    fn a_qwen_tool_call_is_unwrapped_to_the_tool_it_calls() {
        let payload = json!({
            "tool_name": "tool_call",
            "tool_input": { "name": "write_file", "arguments": { "file_path": "/a/b/notes.md" } },
        });
        assert_eq!(tool_summary(&payload).as_deref(), Some("writing notes.md"));
        let bare = json!({ "tool_name": "tool_call", "tool_input": { "name": "mcp__blender__get_scene_info" } });
        assert_eq!(tool_summary(&bare).as_deref(), Some("mcp__blender__get_scene_info"));
    }

    #[test]
    fn read_and_write_and_edit_show_the_file_basename() {
        assert_eq!(
            tool_summary(&json!({ "tool_name": "Read", "tool_input": { "file_path": "/a/b/Sidebar.tsx" } })),
            Some("reading Sidebar.tsx".to_string()),
        );
        assert_eq!(
            tool_summary(&json!({ "tool_name": "Write", "tool_input": { "file_path": "C:\\a\\b\\Sidebar.tsx" } })),
            Some("writing Sidebar.tsx".to_string()),
        );
        assert_eq!(
            tool_summary(&json!({ "tool_name": "Edit", "tool_input": { "file_path": "/a/Sidebar.tsx" } })),
            Some("editing Sidebar.tsx".to_string()),
        );
    }

    #[test]
    fn bash_shows_a_truncated_command() {
        assert_eq!(
            tool_summary(&json!({ "tool_name": "Bash", "tool_input": { "command": "pnpm test" } })),
            Some("running pnpm test".to_string()),
        );
        let long = tool_summary(&json!({
            "tool_name": "Bash",
            "tool_input": { "command": "a very long command that goes on and on and on and on" }
        })).unwrap();
        assert!(long.chars().count() <= 40, "got: {long}");
        assert!(long.ends_with('…'));
    }

    #[test]
    fn unrecognized_tool_falls_back_to_the_bare_name() {
        assert_eq!(
            tool_summary(&json!({ "tool_name": "mcp__n8n-mcp__search_nodes" })),
            Some("mcp__n8n-mcp__search_nodes".to_string()),
        );
    }

    #[test]
    fn missing_tool_name_yields_nothing() {
        assert_eq!(tool_summary(&json!({})), None);
    }

    #[test]
    fn missing_expected_field_falls_back_to_none_for_that_tool() {
        // Read with no file_path in the payload — no basename to show.
        assert_eq!(tool_summary(&json!({ "tool_name": "Read", "tool_input": {} })), None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qwen_hooks_merge_into_the_users_settings_and_keep_theirs() {
        let tmp = tempfile::tempdir().unwrap();
        let qwen = tmp.path().join(".qwen");
        // No ~/.qwen: Qwen Code isn't installed, nothing is created.
        assert_eq!(install_qwen_hooks(&qwen, "/exe"), Ok(false));
        assert!(!qwen.exists());

        fs::create_dir(&qwen).unwrap();
        let path = qwen.join("settings.json");
        fs::write(&path, r#"{"$version": 3, "model": {"name": "Qwen4"}}"#).unwrap();
        assert_eq!(install_qwen_hooks(&qwen, "/exe"), Ok(true));
        let written: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(written["model"]["name"], "Qwen4");
        assert_eq!(written["hooks"]["PostToolUse"][0]["matcher"], "run_shell_command|mcp__.*");
        // Unquoted: Qwen runs it through cmd.exe, which can't take the quotes.
        assert_eq!(command_of(&written, "Stop"), "/exe --too-many-terminals-hook stop");
        // The user's keys keep their order — this is their file, not ours.
        assert!(fs::read_to_string(&path).unwrap().trim_start().starts_with("{\n  \"$version\""));
        // A second launch finds nothing to change.
        assert_eq!(install_qwen_hooks(&qwen, "/exe"), Ok(false));
    }

    #[test]
    fn a_qwen_hook_quotes_the_exe_only_when_it_cannot_do_without() {
        assert_eq!(
            build_qwen_hook_command(r"D:\tmt\tmt.exe", "stop"),
            r"D:\tmt\tmt.exe --too-many-terminals-hook stop"
        );
        assert_eq!(
            build_qwen_hook_command(r"C:\No Short Names\tmt.exe", "stop"),
            r#""C:\No Short Names\tmt.exe" --too-many-terminals-hook stop"#
        );
        // An unquoted command is still recognised as ours, so it's replaced,
        // not added to, on the next launch.
        assert!(is_our_hook(&build_qwen_hook_command("/exe", "stop")));
    }

    #[cfg(windows)]
    #[test]
    fn a_path_with_a_space_gets_its_short_form() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("Too Many Terminals");
        fs::create_dir(&dir).unwrap();
        let exe = dir.join("too-many-terminals.exe");
        fs::write(&exe, "").unwrap();
        let short = qwen_exe_path(&exe.to_string_lossy());
        // Volumes can have 8.3 names switched off; then the path stays as it is.
        assert!(!short.contains(' ') || short == exe.to_string_lossy(), "{short}");
    }

    #[test]
    fn a_qwen_settings_file_that_does_not_parse_is_left_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        fs::write(&path, "{ // a comment\n}").unwrap();
        assert!(install_qwen_hooks(tmp.path(), "/exe").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{ // a comment\n}");
    }

    #[test]
    fn only_a_question_counts_as_waiting_for_input() {
        for (kind, asks) in [
            ("permission_prompt", true),
            ("elicitation_dialog", true),
            ("idle_prompt", false),
            ("auth_success", false),
        ] {
            assert_eq!(asks_for_input(&json!({ "notification_type": kind })), asks, "{kind}");
        }
        assert!(asks_for_input(&json!({ "message": "Claude needs your permission" })));
    }

    #[test]
    fn a_failed_turn_says_why() {
        let ram = json!({ "error": "server_error", "error_details": "RAM low (630 MiB free < 1024 MiB guard)" });
        assert_eq!(stop_failure_text(&ram), "API error: RAM low (630 MiB free < 1024 MiB guard)");
        assert_eq!(stop_failure_text(&json!({ "error": "rate_limit", "error_details": "" })), "API error: rate_limit");
        assert_eq!(stop_failure_text(&json!({})), "API error: unknown");
    }

    #[test]
    fn a_subagent_write_is_not_counted() {
        let push = json!({ "tool_name": "Bash", "tool_input": { "command": "git push" } });
        assert_eq!(write_from_payload(&push).as_deref(), Some("git push"));
        let mut from_agent = push.clone();
        from_agent["agent_id"] = json!("a1b2");
        assert_eq!(write_from_payload(&from_agent), None);
    }

    fn command_of(settings: &Value, event: &str) -> String {
        settings["hooks"][event][0]["hooks"][0]["command"]
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn installs_every_event_pointing_at_our_exe() {
        let settings = merge_settings(json!({}), "/path/to/exe");
        assert_eq!(settings["hooks"]["PostToolUse"][0]["matcher"], "Bash|PowerShell|mcp__.*");
        assert_eq!(settings["hooks"]["Stop"][0]["matcher"], "");
        for (event, arg, _) in HOOK_EVENTS {
            assert_eq!(command_of(&settings, event), format!("\"/path/to/exe\" --too-many-terminals-hook {arg}"));
        }
    }

    #[test]
    fn re_merging_replaces_our_old_entry_without_duplicating() {
        let first = merge_settings(json!({}), "/old/exe");
        let second = merge_settings(first, "/new/exe");
        let group = second["hooks"]["Stop"].as_array().unwrap();
        assert_eq!(group.len(), 1, "should replace, not duplicate, our own entry");
        assert_eq!(command_of(&second, "Stop"), "\"/new/exe\" --too-many-terminals-hook stop");
    }

    #[test]
    fn preserves_user_authored_hooks_for_the_same_event() {
        let existing = json!({
            "hooks": {
                "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "echo user-hook" }] }]
            }
        });
        let merged = merge_settings(existing, "/path/to/exe");
        let group = merged["hooks"]["Stop"].as_array().unwrap();
        assert_eq!(group.len(), 2);
        assert!(group.iter().any(|g| g["hooks"][0]["command"] == "echo user-hook"));
        assert!(group.iter().any(|g| is_our_group(g)));
    }

    #[test]
    fn preserves_unrelated_top_level_keys() {
        let existing = json!({ "permissions": { "allow": ["Bash"] } });
        let merged = merge_settings(existing, "/exe");
        assert_eq!(merged["permissions"]["allow"][0], "Bash");
    }

    #[test]
    fn is_our_hook_recognizes_current_and_legacy_markers() {
        assert!(is_our_hook("\"/exe\" --too-many-terminals-hook stop"));
        assert!(is_our_hook("\"/exe\" --claude-terminal-hook stop"));
        assert!(!is_our_hook("echo user-hook"));
    }

    #[test]
    fn is_our_hook_recognizes_electron_era_node_hooks() {
        // macOS bundle path (the app was later deleted → MODULE_NOT_FOUND spam).
        assert!(is_our_hook(
            "node \"/Applications/ClaudeTerminal.app/Contents/Resources/hooks/on-stop.js\""
        ));
        // Windows Squirrel install path.
        assert!(is_our_hook(
            "node \"C:\\Users\\x\\AppData\\Local\\ClaudeTerminal\\app-1.4.1\\resources\\hooks\\on-prompt-submit.js\""
        ));
        // Linux path.
        assert!(is_our_hook(
            "node \"/usr/lib/claude-terminal/resources/hooks/on-session-end.js\""
        ));
        // User-authored node hooks with other script names stay untouched.
        assert!(!is_our_hook("node \"/home/x/my-hooks/notify.js\""));
        assert!(!is_our_hook("node \"/home/x/hooks/on-custom.js\""));
    }

    #[test]
    fn merge_strips_stale_electron_era_entries() {
        let existing = json!({
            "hooks": {
                "Stop": [{
                    "matcher": "",
                    "hooks": [{
                        "type": "command",
                        "command": "node \"/Applications/ClaudeTerminal.app/Contents/Resources/hooks/on-stop.js\"",
                        "timeout": 10
                    }]
                }]
            }
        });
        let merged = merge_settings(existing, "/new/exe");
        let group = merged["hooks"]["Stop"].as_array().unwrap();
        assert_eq!(group.len(), 1, "stale Electron entry should be replaced, not kept alongside");
        assert_eq!(command_of(&merged, "Stop"), "\"/new/exe\" --too-many-terminals-hook stop");
    }

    #[test]
    fn uninstall_removes_only_our_entries() {
        // The stale entry uses the legacy pre-rename marker, exercising the
        // back-compat path that strips hooks installed by an older build.
        let existing = json!({
            "hooks": {
                "Stop": [
                    { "matcher": "", "hooks": [{ "type": "command", "command": "echo user-hook" }] },
                    { "matcher": "", "hooks": [{ "type": "command", "command": "\"/exe\" --claude-terminal-hook stop" }] },
                ]
            }
        });
        let cleaned = remove_our_hooks(existing);
        let group = cleaned["hooks"]["Stop"].as_array().unwrap();
        assert_eq!(group.len(), 1);
        assert_eq!(group[0]["hooks"][0]["command"], "echo user-hook");
    }

    #[test]
    fn uninstall_drops_hooks_key_when_nothing_left() {
        let existing = merge_settings(json!({}), "/exe");
        let cleaned = remove_our_hooks(existing);
        assert!(cleaned.as_object().unwrap().get("hooks").is_none());
    }

    #[test]
    fn uninstall_keeps_other_top_level_keys_even_when_hooks_empty() {
        let mut existing = merge_settings(json!({}), "/exe");
        existing["permissions"] = json!({ "allow": ["Bash"] });
        let cleaned = remove_our_hooks(existing);
        assert!(cleaned.as_object().unwrap().get("hooks").is_none());
        assert_eq!(cleaned["permissions"]["allow"][0], "Bash");
    }

    #[test]
    fn install_and_uninstall_round_trip_on_disk() {
        let tmp = tempfile::tempdir().unwrap();
        install_hooks(tmp.path(), "/exe").unwrap();
        let path = settings_path(tmp.path());
        assert!(path.exists());

        uninstall_hooks(tmp.path()).unwrap();
        assert!(!path.exists(), "file should be removed once empty");
    }

    #[test]
    fn install_preserves_existing_file_content_across_calls() {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join(".claude")).unwrap();
        fs::write(
            settings_path(tmp.path()),
            json!({ "permissions": { "allow": ["Bash"] } }).to_string(),
        ).unwrap();

        install_hooks(tmp.path(), "/exe").unwrap();
        let raw = fs::read_to_string(settings_path(tmp.path())).unwrap();
        let saved: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(saved["permissions"]["allow"][0], "Bash");
        assert_eq!(command_of(&saved, "SessionStart"), "\"/exe\" --too-many-terminals-hook session-start");
    }

    #[test]
    fn reinstall_with_same_exe_skips_the_write() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(install_hooks(tmp.path(), "/exe").unwrap(), "first install writes");
        assert!(!install_hooks(tmp.path(), "/exe").unwrap(), "identical reinstall must not touch the file");
    }

    #[test]
    fn reinstall_with_a_new_exe_path_rewrites() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(install_hooks(tmp.path(), "/old-exe").unwrap());
        assert!(install_hooks(tmp.path(), "/new-exe").unwrap(), "changed exe path must rewrite");
        let raw = fs::read_to_string(settings_path(tmp.path())).unwrap();
        let saved: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(command_of(&saved, "SessionStart"), "\"/new-exe\" --too-many-terminals-hook session-start");
    }

    #[test]
    fn uninstall_is_a_noop_when_file_is_missing() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(uninstall_hooks(tmp.path()).is_ok());
    }

    // Records shaped as Claude Code 2.1 writes them, trimmed to what's read.
    const SHELL: &str = r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"Command running in background with ID: b1"}]},"toolUseResult":{"backgroundTaskId":"b1"}}"#;
    const MONITOR: &str = r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"Monitor started"}]},"toolUseResult":{"persistent":false,"taskId":"m1","timeoutMs":300000}}"#;
    const AGENT: &str = r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"Async agent launched"}]},"toolUseResult":{"isAsync":true,"status":"async_launched","agentId":"a1"}}"#;
    const DONE_B1: &str = r#"{"type":"user","message":{"content":"<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>"}}"#;

    fn transcript(lines: &[&str]) -> String {
        lines.join("\n")
    }

    #[test]
    fn counts_background_launches() {
        assert_eq!(open_background(&transcript(&[SHELL, MONITOR, AGENT])), (2, 1));
    }

    #[test]
    fn a_final_notice_closes_its_task() {
        assert_eq!(open_background(&transcript(&[SHELL, AGENT, DONE_B1])), (0, 1));
    }

    #[test]
    fn a_notice_without_a_status_is_a_monitor_event_not_the_end() {
        let event = r#"{"type":"user","message":{"content":"<task-notification>\n<task-id>m1</task-id>\n<event>restart: 40%</event>\n</task-notification>"}}"#;
        assert_eq!(open_background(&transcript(&[MONITOR, event])), (1, 0));
    }

    #[test]
    fn one_notice_can_close_several_tasks() {
        let second = SHELL.replace("b1", "b2");
        let orphans = r#"{"type":"user","message":{"content":"<task-notification>\n<task-id>b1</task-id>\n<task-id>b2</task-id>\n<status>stopped</status>\n</task-notification>"}}"#;
        assert_eq!(open_background(&transcript(&[SHELL, &second, orphans])), (0, 0));
    }

    #[test]
    fn task_stop_closes_a_task() {
        let stop = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"TaskStop","input":{"task_id":"b1"}}]}}"#;
        assert_eq!(open_background(&transcript(&[SHELL, stop])), (0, 0));
    }

    #[test]
    fn a_queued_or_attached_notice_closes_its_task_too() {
        // Queued while the agent was busy: the task has ended all the same.
        let queued = r#"{"type":"queue-operation","operation":"enqueue","content":"<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>"}"#;
        assert_eq!(open_background(&transcript(&[SHELL, queued])), (0, 0));
        let attached = r#"{"type":"attachment","attachment":{"type":"queued_command","prompt":"<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>"}}"#;
        assert_eq!(open_background(&transcript(&[AGENT, attached])), (0, 0));
    }

    #[test]
    fn the_agent_quoting_a_notice_closes_nothing() {
        let quote = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"<task-notification><task-id>b1</task-id><status>completed</status></task-notification>"}]}}"#;
        assert_eq!(open_background(&transcript(&[SHELL, quote])), (1, 0));
    }

    #[test]
    fn a_foreground_agent_is_not_background_work() {
        let agent = r#"{"type":"user","message":{"content":[]},"toolUseResult":{"status":"completed","agentId":"a9"}}"#;
        assert_eq!(open_background(agent), (0, 0));
    }

    #[test]
    fn background_label_reads_like_the_footer() {
        assert_eq!(background_label(1, 2).as_deref(), Some("1 shell · 2 agents"));
        assert_eq!(background_label(3, 0).as_deref(), Some("3 shells"));
        assert_eq!(background_label(0, 1).as_deref(), Some("1 agent"));
        assert_eq!(background_label(0, 0), None);
    }

    #[test]
    fn limits_are_told_from_other_api_errors() {
        assert!(is_limit(&json!({ "error": "rate_limit" })));
        assert!(is_limit(&json!({ "error": "unknown", "error_details": "You've reached your usage limit" })));
        assert!(!is_limit(&json!({ "error": "server_error", "error_details": "RAM low" })));
        assert!(!is_limit(&json!({})));
    }
}
