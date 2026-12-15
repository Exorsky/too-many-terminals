//! Receives newline-delimited JSON messages from hook-client invocations
//! (see `hooks::run_hook_client`) over a per-launch named pipe (Windows) /
//! Unix domain socket (macOS/Linux), and routes each to a frontend event or
//! the naming queue. One connection per message — hook clients are
//! short-lived processes that connect, write one line, and exit.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};

use crate::cli::{Cli, Turn};
use crate::hooks;
use crate::namer::{NamingJob, NamingQueue};

pub fn pipe_path() -> String {
    #[cfg(windows)]
    {
        format!(r"\\.\pipe\too-many-terminals-hooks-{}", std::process::id())
    }
    #[cfg(not(windows))]
    {
        std::env::temp_dir()
            .join(format!("too-many-terminals-hooks-{}.sock", std::process::id()))
            .to_string_lossy()
            .into_owned()
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HookMessage {
    tab_id: String,
    event: String,
    data: Option<String>,
}

#[derive(Debug, PartialEq)]
enum RoutedAction {
    /// `detail` is set alongside `working` — a short "what Claude is doing
    /// right now" label from the PreToolUse payload (`hooks::tool_summary`) —
    /// and alongside `requires_response`, where it is the Notification's own
    /// message ("Claude needs your permission to use Bash"). idle/new carry
    /// `None`.
    Status { tab_id: String, status: &'static str, detail: Option<String> },
    /// A tool call that changed something outside the machine
    /// (`activity::write_label`), reported by PostToolUse.
    Write { tab_id: String, label: String },
    SessionResolved { tab_id: String, session_id: String },
    GenerateName { tab_id: String, message: String },
    NamingFlagReset { tab_id: String },
}

#[derive(Deserialize)]
struct ReadyPayload {
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    source: Option<String>,
    #[serde(rename = "transcriptPath")]
    transcript_path: Option<String>,
}

/// What a hook message means for the session's turn, for `tmt wait` — read
/// off the routed actions so the idle nudge, already dropped there, can't
/// end a turn here either. SessionStart's `idle` is not a turn ending.
fn turn_of(msg: &HookMessage, actions: &[RoutedAction]) -> Option<Turn> {
    match msg.event.as_str() {
        "tab:prompt" | "tab:status:working" => Some(Turn::Started),
        "tab:status:idle" => Some(Turn::Stopped),
        "tab:status:input" => actions.iter().find_map(|a| match a {
            RoutedAction::Status { status: "requires_response", detail, .. } => Some(Turn::Asking(detail.clone())),
            _ => None,
        }),
        _ => None,
    }
}

/// Pure routing logic (no I/O) — figures out what a raw hook message means.
/// Kept separate from the async server loop so it's unit-testable.
fn route_message(msg: &HookMessage) -> Vec<RoutedAction> {
    match msg.event.as_str() {
        // `data` is the PreToolUse activity summary (`hooks::tool_summary`),
        // already truncated/sanitized on the hook-client side — passed
        // through as-is, empty just means it couldn't summarize this tool.
        "tab:status:working" => vec![RoutedAction::Status {
            tab_id: msg.tab_id.clone(),
            status: "working",
            detail: msg.data.clone(),
        }],
        "tab:status:idle" => vec![RoutedAction::Status { tab_id: msg.tab_id.clone(), status: "idle", detail: None }],
        // Claude Code's Notification hook fires both for genuine permission/
        // input requests AND as an idle nudge ("Claude is waiting for your
        // input") ~60s after a turn ends, even when Claude asked nothing. Only
        // the former should chase the user; ignoring the idle nudge keeps a
        // finished-but-unanswered session out of the "Waiting on you" strip.
        // A missing message defaults to requires_response (fail toward
        // surfacing).
        "tab:status:input" => {
            let is_idle_nudge = msg
                .data
                .as_deref()
                .is_some_and(|m| m.to_lowercase().contains("waiting for your input"));
            if is_idle_nudge {
                vec![]
            } else {
                vec![RoutedAction::Status {
                    tab_id: msg.tab_id.clone(),
                    status: "requires_response",
                    detail: msg.data.clone().filter(|m| !m.trim().is_empty()),
                }]
            }
        }

        "tab:write" => match msg.data.as_deref() {
            Some(label) if !label.trim().is_empty() => {
                vec![RoutedAction::Write { tab_id: msg.tab_id.clone(), label: label.to_string() }]
            }
            _ => vec![],
        },

        "tab:ready" => {
            let ready: Option<ReadyPayload> = msg.data.as_deref().and_then(|d| serde_json::from_str(d).ok());
            let session_id = ready.as_ref().and_then(|r| r.session_id.clone());
            let source = ready.as_ref().and_then(|r| r.source.clone());

            let mut actions = vec![RoutedAction::Status {
                tab_id: msg.tab_id.clone(),
                status: if session_id.is_some() { "idle" } else { "new" },
                detail: None,
            }];
            if let Some(session_id) = session_id {
                actions.push(RoutedAction::SessionResolved { tab_id: msg.tab_id.clone(), session_id });
            }
            // `/clear` starts a fresh conversation in the same tab — let it be
            // auto-named again from the next prompt.
            if source.as_deref() == Some("clear") {
                actions.push(RoutedAction::NamingFlagReset { tab_id: msg.tab_id.clone() });
            }
            actions
        }

        "tab:generate-name" => match msg.data.as_deref() {
            Some(prompt) if !prompt.trim().is_empty() => {
                vec![RoutedAction::GenerateName { tab_id: msg.tab_id.clone(), message: prompt.to_string() }]
            }
            _ => vec![],
        },

        // "tab:closed" (SessionEnd fires on real exit AND /clear; real exits
        // are already handled by the pty's own exit event) and anything
        // unrecognized are intentionally ignored.
        _ => vec![],
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TabStatusPayload {
    tab_id: String,
    status: String,
    detail: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TabWritePayload {
    tab_id: String,
    label: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SessionResolvedPayload {
    tab_id: String,
    session_id: String,
}

/// Marks a session as waiting on the person for something no hook reports —
/// for the row, the notification and `tmt wait` alike.
pub(crate) fn needs_person(app: &AppHandle, tab_id: &str, asking: &str) {
    app.state::<Cli>().observe(tab_id, Turn::Asking(Some(asking.to_string())));
    let _ = app.emit(
        "claude-tab-status",
        TabStatusPayload { tab_id: tab_id.to_string(), status: "requires_response".into(), detail: Some(asking.to_string()) },
    );
}

fn apply_action(action: RoutedAction, app: &AppHandle, naming_queue: &NamingQueue) {
    match action {
        RoutedAction::Status { tab_id, status, detail } => {
            let _ = app.emit("claude-tab-status", TabStatusPayload { tab_id, status: status.to_string(), detail });
        }
        RoutedAction::Write { tab_id, label } => {
            let _ = app.emit("claude-tab-write", TabWritePayload { tab_id, label });
        }
        RoutedAction::SessionResolved { tab_id, session_id } => {
            let _ = app.emit("claude-session-resolved", SessionResolvedPayload { tab_id, session_id });
        }
        RoutedAction::GenerateName { tab_id, message } => {
            naming_queue.submit(NamingJob { tab_id, message });
        }
        RoutedAction::NamingFlagReset { tab_id } => {
            hooks::reset_naming_flag(&tab_id);
        }
    }
}

async fn handle_connection<S: AsyncRead + AsyncWrite + Unpin>(stream: S, app: AppHandle, naming_queue: NamingQueue) {
    let (read, mut write) = tokio::io::split(stream);
    let mut lines = BufReader::new(read).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if line.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else { continue };
        let Ok(msg) = serde_json::from_value::<HookMessage>(value) else { continue };
        // `tmt …`: the one kind of message that gets an answer.
        if msg.event.starts_with("cli:") {
            let reply = answer_cli(&msg, &app).await;
            let _ = write.write_all(format!("{reply}\n").as_bytes()).await;
            let _ = write.flush().await;
            continue;
        }
        let cli = app.state::<Cli>();
        if msg.event == "tab:ready" {
            let ready: Option<ReadyPayload> = msg.data.as_deref().and_then(|d| serde_json::from_str(d).ok());
            cli.register(&msg.tab_id);
            cli.ready(&msg.tab_id);
            if let Some(path) = ready.and_then(|r| r.transcript_path) {
                cli.set_transcript(&msg.tab_id, path);
            }
        }
        let actions = route_message(&msg);
        if let Some(turn) = turn_of(&msg, &actions) {
            cli.observe(&msg.tab_id, turn);
        }
        for action in actions {
            apply_action(action, &app, &naming_queue);
        }
    }
}

/// How long a `tmt` request waits for the app's answer — making a worktree
/// for `start` is the slow part, a few seconds at most.
const APP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// Between a `tmt send` paste and its Enter (see App.tsx QWEN_ENTER_DELAY_MS).
const SEND_ENTER_DELAY: std::time::Duration = std::time::Duration::from_millis(1000);

/// Puts a request to the frontend, which owns the sessions and the To-Dos,
/// and waits for its `cli_reply`.
async fn ask_app(app: &AppHandle, event: &str, mut request: Value) -> Value {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed).to_string();
    let cli = app.state::<Cli>();
    let rx = cli.pending_start(id.clone());
    request["requestId"] = json!(id);
    let _ = app.emit(event, request);
    match tokio::time::timeout(APP_TIMEOUT, rx).await {
        Ok(Ok(reply)) => reply,
        _ => {
            // Forget the request, or its entry would stay forever.
            cli.finish_start(&id, Value::Null);
            json!({ "error": "the app didn't answer" })
        }
    }
}

/// The sessions a request is about, as the frontend names them: where each
/// one's transcript is found.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionRef {
    session: String,
    name: String,
    state: String,
    agent: String,
    cwd: String,
    session_id: Option<String>,
    last_active: Option<String>,
    /// For `send`: what goes before the text, saying an agent wrote it.
    #[serde(default)]
    note: String,
}

fn transcript_of(app: &AppHandle, s: &SessionRef) -> Option<std::path::PathBuf> {
    let id = s.session_id.as_deref().unwrap_or_default();
    crate::commands::recap_transcript(&app.state::<Cli>(), &s.session, &s.agent, &s.cwd, id)
}

/// `tmt recap`: each session and where it stands. Reads whole transcripts, so
/// it runs off the async threads.
fn recaps(app: &AppHandle, sessions: Vec<SessionRef>, full: bool) -> Value {
    let list: Vec<Value> = sessions
        .iter()
        .map(|s| {
            let transcript = transcript_of(app, s).and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
            let stored = s
                .session_id
                .as_deref()
                .filter(|id| crate::recap::valid_session_id(id))
                .and_then(|id| crate::recap::load(&crate::commands::recap_dir()?, id));
            let mut entry = crate::recap::standing(stored, &transcript, full);
            entry["session"] = json!(s.session);
            entry["name"] = json!(s.name);
            entry["state"] = json!(s.state);
            if let Some(at) = &s.last_active {
                entry["lastActive"] = json!(at);
            }
            entry
        })
        .collect();
    json!({ "recaps": list })
}

async fn answer_cli(msg: &HookMessage, app: &AppHandle) -> Value {
    if !crate::commands::agent_control() {
        return json!({ "error": "the person turned this off (Settings › Sessions › Let agents use the app)" });
    }
    let data: Value = msg.data.as_deref().and_then(|d| serde_json::from_str(d).ok()).unwrap_or(Value::Null);
    let cli = app.state::<Cli>();
    let session = data.get("session").and_then(Value::as_str).unwrap_or_default();
    let ask = |op: &str, data: Value| ask_app(app, "cli-request", json!({ "tabId": msg.tab_id, "op": op, "data": data }));
    // Which sessions a caller may read or write is the frontend's call: it
    // knows who opened whom (src/lib/agent-cli.ts).
    let mut target = None;
    if matches!(msg.event.as_str(), "cli:wait" | "cli:send" | "cli:read") {
        let reply = ask("access", json!({ "session": session, "write": msg.event == "cli:send" })).await;
        if reply.get("error").is_some() {
            return reply;
        }
        target = serde_json::from_value::<SessionRef>(reply).ok();
    }
    match msg.event.as_str() {
        "cli:start" => {
            let mut request = data.clone();
            request["parentTabId"] = json!(msg.tab_id);
            let reply = ask_app(app, "cli-start", request).await;
            if let Some(tab) = reply.get("session").and_then(Value::as_str) {
                cli.register(tab);
            }
            reply
        }
        "cli:list" => ask("list", data).await,
        "cli:todo" => ask("todo", data).await,
        "cli:recap" => {
            let full = data.get("session").is_some();
            let reply = ask("recap", data).await;
            if reply.get("error").is_some() {
                return reply;
            }
            let sessions: Vec<SessionRef> = serde_json::from_value(reply["sessions"].clone()).unwrap_or_default();
            let app = app.clone();
            let mut answer = tauri::async_runtime::spawn_blocking(move || recaps(&app, sessions, full))
                .await
                .unwrap_or_else(|e| json!({ "error": e.to_string() }));
            if let Some(more) = reply.get("more") {
                answer["more"] = more.clone();
            }
            answer
        }
        "cli:wait" => match cli.wait(session) {
            Err(e) => json!({ "error": e }),
            Ok(Ok(outcome)) => serde_json::to_value(outcome).unwrap_or(Value::Null),
            Ok(Err(rx)) => {
                let secs = data.get("timeout").and_then(Value::as_u64).unwrap_or(crate::cli::DEFAULT_WAIT_SECS);
                match tokio::time::timeout(std::time::Duration::from_secs(secs), rx).await {
                    Ok(Ok(outcome)) => serde_json::to_value(outcome).unwrap_or(Value::Null),
                    Ok(Err(_)) => json!({ "error": "the app stopped waiting" }),
                    Err(_) => json!({ "outcome": "timeout" }),
                }
            }
        },
        "cli:send" => {
            // No answer naming the sender, no text: it would pass for the person's.
            let Some(from) = target.filter(|t| !t.note.is_empty()) else {
                return json!({ "error": "the app didn't say who is sending" });
            };
            let text = format!("{}{}", from.note, data.get("text").and_then(Value::as_str).unwrap_or_default());
            if let Err(e) = cli.prepare_send(session) {
                return json!({ "error": e });
            }
            let ptys = app.state::<crate::pty::PtyManager>();
            if let Err(e) = ptys.write(session, &format!("\x1b[200~{text}\x1b[201~")) {
                return json!({ "error": format!("it isn't running ({e})") });
            }
            // Enter on its own, after the paste has settled: Qwen on Windows
            // drops an Enter that comes within 500 ms of a paste.
            tokio::time::sleep(SEND_ENTER_DELAY).await;
            match ptys.write(session, "\r") {
                Ok(()) => json!({ "sent": true }),
                Err(e) => json!({ "error": format!("it stopped before the text was submitted ({e})") }),
            }
        }
        "cli:read" => match target.and_then(|t| transcript_of(app, &t)) {
            None => json!({ "error": format!("no transcript for session {session} yet") }),
            Some(path) => {
                // Right after `wait`, the answer may still be on its way to the file.
                for _ in 0..10 {
                    if let Some(text) = std::fs::read_to_string(&path).ok().as_deref().and_then(crate::cli::last_reply) {
                        return json!({ "text": text });
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                }
                json!({ "error": "no answer in the transcript yet" })
            }
        },
        other => json!({ "error": format!("unknown request {other}") }),
    }
}

pub fn start(app: AppHandle, naming_queue: NamingQueue, path: String) {
    tauri::async_runtime::spawn(async move {
        #[cfg(windows)]
        run_windows(app, naming_queue, path).await;
        #[cfg(not(windows))]
        run_unix(app, naming_queue, path).await;
    });
}

#[cfg(windows)]
async fn run_windows(app: AppHandle, naming_queue: NamingQueue, path: String) {
    use tokio::net::windows::named_pipe::ServerOptions;
    loop {
        let Ok(server) = ServerOptions::new().create(&path) else { return };
        if server.connect().await.is_err() {
            continue;
        }
        let app = app.clone();
        let naming_queue = naming_queue.clone();
        tauri::async_runtime::spawn(async move {
            handle_connection(server, app, naming_queue).await;
        });
    }
}

#[cfg(not(windows))]
async fn run_unix(app: AppHandle, naming_queue: NamingQueue, path: String) {
    let _ = std::fs::remove_file(&path); // stale socket from a crashed previous run
    let Ok(listener) = tokio::net::UnixListener::bind(&path) else { return };
    while let Ok((stream, _)) = listener.accept().await {
        let app = app.clone();
        let naming_queue = naming_queue.clone();
        tauri::async_runtime::spawn(async move {
            handle_connection(stream, app, naming_queue).await;
        });
    }
    let _ = std::fs::remove_file(&path);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(tab_id: &str, event: &str, data: Option<&str>) -> HookMessage {
        HookMessage { tab_id: tab_id.to_string(), event: event.to_string(), data: data.map(str::to_string) }
    }

    #[test]
    fn only_a_real_stop_or_question_ends_a_turn_for_tmt_wait() {
        let turn = |event: &str, data: Option<&str>| {
            let m = msg("t1", event, data);
            turn_of(&m, &route_message(&m))
        };
        assert_eq!(turn("tab:prompt", None), Some(Turn::Started));
        assert_eq!(turn("tab:status:working", Some("reading a.rs")), Some(Turn::Started));
        assert_eq!(turn("tab:status:idle", None), Some(Turn::Stopped));
        assert_eq!(turn("tab:status:input", Some("Allow Bash?")), Some(Turn::Asking(Some("Allow Bash?".into()))));
        // The idle nudge and SessionStart's idle are not the end of a turn.
        assert_eq!(turn("tab:status:input", Some("Claude is waiting for your input")), None);
        assert_eq!(turn("tab:ready", Some(r#"{"sessionId":"s"}"#)), None);
    }

    #[test]
    fn tool_use_maps_to_working() {
        let actions = route_message(&msg("t1", "tab:status:working", None));
        assert_eq!(actions, vec![RoutedAction::Status { tab_id: "t1".into(), status: "working", detail: None }]);
    }

    #[test]
    fn tool_use_carries_the_activity_summary_through_as_detail() {
        let actions = route_message(&msg("t1", "tab:status:working", Some("editing Sidebar.tsx")));
        assert_eq!(
            actions,
            vec![RoutedAction::Status { tab_id: "t1".into(), status: "working", detail: Some("editing Sidebar.tsx".into()) }],
        );
    }

    #[test]
    fn stop_maps_to_idle() {
        let actions = route_message(&msg("t1", "tab:status:idle", None));
        assert_eq!(actions, vec![RoutedAction::Status { tab_id: "t1".into(), status: "idle", detail: None }]);
    }

    #[test]
    fn notification_without_message_defaults_to_requires_response() {
        let actions = route_message(&msg("t1", "tab:status:input", None));
        assert_eq!(actions, vec![RoutedAction::Status { tab_id: "t1".into(), status: "requires_response", detail: None }]);
    }

    #[test]
    fn permission_notification_maps_to_requires_response() {
        let actions = route_message(&msg("t1", "tab:status:input", Some("Claude needs your permission to use Bash")));
        assert_eq!(
            actions,
            vec![RoutedAction::Status {
                tab_id: "t1".into(),
                status: "requires_response",
                detail: Some("Claude needs your permission to use Bash".into()),
            }],
        );
    }

    #[test]
    fn write_carries_its_label_and_ignores_blank_ones() {
        let actions = route_message(&msg("t1", "tab:write", Some("git push origin x")));
        assert_eq!(actions, vec![RoutedAction::Write { tab_id: "t1".into(), label: "git push origin x".into() }]);
        assert!(route_message(&msg("t1", "tab:write", Some(" "))).is_empty());
        assert!(route_message(&msg("t1", "tab:write", None)).is_empty());
    }

    #[test]
    fn idle_waiting_notification_is_ignored() {
        // The ~60s idle nudge must not flip a finished session to
        // requires_response (that's the false "Waiting on you" bug).
        let actions = route_message(&msg("t1", "tab:status:input", Some("Claude is waiting for your input")));
        assert!(actions.is_empty());
    }

    #[test]
    fn session_start_with_id_yields_idle_and_session_resolved() {
        let data = r#"{"sessionId":"sess-1","source":"startup"}"#;
        let actions = route_message(&msg("t1", "tab:ready", Some(data)));
        assert_eq!(actions, vec![
            RoutedAction::Status { tab_id: "t1".into(), status: "idle", detail: None },
            RoutedAction::SessionResolved { tab_id: "t1".into(), session_id: "sess-1".into() },
        ]);
    }

    #[test]
    fn session_start_without_id_yields_new_only() {
        let data = r#"{"sessionId":null,"source":"startup"}"#;
        let actions = route_message(&msg("t1", "tab:ready", Some(data)));
        assert_eq!(actions, vec![RoutedAction::Status { tab_id: "t1".into(), status: "new", detail: None }]);
    }

    #[test]
    fn session_start_with_clear_source_also_resets_naming_flag() {
        let data = r#"{"sessionId":"sess-2","source":"clear"}"#;
        let actions = route_message(&msg("t1", "tab:ready", Some(data)));
        assert_eq!(actions, vec![
            RoutedAction::Status { tab_id: "t1".into(), status: "idle", detail: None },
            RoutedAction::SessionResolved { tab_id: "t1".into(), session_id: "sess-2".into() },
            RoutedAction::NamingFlagReset { tab_id: "t1".into() },
        ]);
    }

    #[test]
    fn generate_name_carries_the_prompt() {
        let actions = route_message(&msg("t1", "tab:generate-name", Some("fix the bug")));
        assert_eq!(actions, vec![RoutedAction::GenerateName { tab_id: "t1".into(), message: "fix the bug".into() }]);
    }

    #[test]
    fn generate_name_ignores_blank_prompt() {
        assert!(route_message(&msg("t1", "tab:generate-name", Some("   "))).is_empty());
        assert!(route_message(&msg("t1", "tab:generate-name", None)).is_empty());
    }

    #[test]
    fn tab_closed_and_unknown_events_are_ignored() {
        assert!(route_message(&msg("t1", "tab:closed", None)).is_empty());
        assert!(route_message(&msg("t1", "something:else", None)).is_empty());
    }

    #[test]
    fn malformed_ready_payload_falls_back_to_new() {
        let actions = route_message(&msg("t1", "tab:ready", Some("not json")));
        assert_eq!(actions, vec![RoutedAction::Status { tab_id: "t1".into(), status: "new", detail: None }]);
    }
}
