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
        // Background tasks still running: the work isn't done, so `wait`
        // keeps waiting — a finished task wakes the agent for another turn.
        "tab:status:idle" if is_status(actions, "watching") => Some(Turn::Started),
        "tab:status:idle" => Some(Turn::Stopped),
        "tab:status:input" | "tab:status:limited" => actions.iter().find_map(|a| match a {
            RoutedAction::Status { status: "requires_response" | "limited", detail, .. } => Some(Turn::Asking(detail.clone())),
            _ => None,
        }),
        _ => None,
    }
}

fn is_status(actions: &[RoutedAction], wanted: &str) -> bool {
    actions.iter().any(|a| matches!(a, RoutedAction::Status { status, .. } if *status == wanted))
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
        // `data` names background tasks still running (`hooks::watching_detail`).
        "tab:status:idle" => {
            let background = msg.data.clone().filter(|d| !d.trim().is_empty());
            let status = if background.is_some() { "watching" } else { "idle" };
            vec![RoutedAction::Status { tab_id: msg.tab_id.clone(), status, detail: background }]
        }
        // A rate or usage limit stopped the turn; `data` is the error.
        "tab:status:limited" => {
            vec![RoutedAction::Status { tab_id: msg.tab_id.clone(), status: "limited", detail: msg.data.clone() }]
        }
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
async fn ask_app(app: &AppHandle, event: &str, request: Value) -> Value {
    ask_app_for(app, event, request, APP_TIMEOUT).await
}

/// How long a model call may wait for the person to allow it in the app.
const APPROVAL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(600);

async fn ask_app_for(app: &AppHandle, event: &str, mut request: Value, timeout: std::time::Duration) -> Value {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed).to_string();
    let cli = app.state::<Cli>();
    let rx = cli.pending_start(id.clone());
    request["requestId"] = json!(id);
    let _ = app.emit(event, request);
    match tokio::time::timeout(timeout, rx).await {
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

/// `tmt search`: the History search, with each hit's session in the app (when
/// it is there) and where its transcript is. `sessions` is what the frontend
/// says this caller may see; the caller's own conversation is left out.
fn search(text: &str, sessions: &[SearchRef]) -> Value {
    const LIMIT: usize = 20;
    let Some(root) = crate::session_history::projects_root() else { return json!({ "error": "no home folder" }) };
    let own = sessions.iter().find(|s| s.you).and_then(|s| s.session_id.as_deref());
    // One more than the limit for the caller's own, one to know there are more.
    let mut hits = crate::session_history::search_transcripts(&root, text, LIMIT + 2);
    hits.retain(|h| Some(h.session_id.as_str()) != own);
    let more = hits.len() > LIMIT;
    hits.truncate(LIMIT);
    let rows: Vec<Value> = hits
        .iter()
        .map(|h| {
            let file = root.join(crate::session_history::encode_project_dir(&h.project_dir)).join(format!("{}.jsonl", h.session_id));
            let mut row = json!({
                "project": h.project_dir, "lastActive": h.last_used_iso, "by": h.role,
                "snippet": h.snippet, "matches": h.match_count, "transcript": file,
            });
            if let Some(s) = sessions.iter().find(|s| s.session_id.as_deref() == Some(&h.session_id)) {
                row["session"] = json!(s.session);
                row["name"] = json!(s.name);
            }
            row
        })
        .collect();
    let mut answer = json!({ "hits": rows });
    if more {
        answer["more"] = json!("older ones not shown; a longer phrase narrows it");
    }
    answer
}

/// A session of the app, to name a search hit by.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchRef {
    session: String,
    name: String,
    session_id: Option<String>,
    #[serde(default)]
    you: bool,
}

/// A session's last answer. Right after its turn ends the text may still be on
/// its way to the file, so it is given a few seconds.
async fn answer_of(path: &std::path::Path) -> Option<String> {
    for _ in 0..10 {
        if let Some(text) = std::fs::read_to_string(path).ok().as_deref().and_then(crate::cli::last_reply) {
            return Some(text);
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    None
}

/// How a wait ended, as the caller reads it: a finished turn brings its answer.
async fn waited(outcome: crate::cli::Outcome, transcript: Option<std::path::PathBuf>) -> Value {
    let done = outcome == crate::cli::Outcome::Done;
    let mut reply = serde_json::to_value(outcome).unwrap_or(Value::Null);
    if let Some(path) = transcript.filter(|_| done) {
        if let Some(text) = answer_of(&path).await {
            reply["answer"] = json!(text);
        }
    }
    reply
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
            if let Err(refused) = paid_session(app, &msg.tab_id, &data).await {
                return refused;
            }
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
        "cli:search" => {
            let reply = ask("search", json!({})).await;
            if reply.get("error").is_some() {
                return reply;
            }
            let sessions: Vec<SearchRef> = serde_json::from_value(reply["sessions"].clone()).unwrap_or_default();
            let text = data.get("text").and_then(Value::as_str).unwrap_or_default().to_string();
            tauri::async_runtime::spawn_blocking(move || search(&text, &sessions))
                .await
                .unwrap_or_else(|e| json!({ "error": e.to_string() }))
        }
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
            Ok(Ok(outcome)) => waited(outcome, target.and_then(|t| transcript_of(app, &t))).await,
            Ok(Err(rx)) => {
                let secs = data.get("timeout").and_then(Value::as_u64).unwrap_or(crate::cli::DEFAULT_WAIT_SECS);
                match tokio::time::timeout(std::time::Duration::from_secs(secs), rx).await {
                    Ok(Ok(outcome)) => {
                        // Asked again: when the wait began, a new session had no file yet.
                        let now = ask("access", json!({ "session": session, "write": false })).await;
                        let now = serde_json::from_value::<SessionRef>(now).ok();
                        waited(outcome, now.and_then(|t| transcript_of(app, &t))).await
                    }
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
            Some(path) => match answer_of(&path).await {
                Some(text) => json!({ "text": text }),
                None => json!({ "error": "no answer in the transcript yet" }),
            },
        },
        "cli:models" => models(app, &msg.tab_id).await,
        "cli:ask" => ask_model(app, &msg.tab_id, &data).await,
        other => json!({ "error": format!("unknown request {other}") }),
    }
}

/// Who is calling, as the frontend knows it: the session's folder and agent.
#[derive(Deserialize)]
struct Caller {
    cwd: String,
    agent: String,
}

/// The settings and the caller, and whether this caller may call models at all.
async fn provider_context(app: &AppHandle, tab: &str) -> Result<(crate::settings::ProvidersSettings, Caller), Value> {
    let reply = ask_app(app, "cli-request", json!({ "tabId": tab, "op": "caller", "data": {} })).await;
    if reply.get("error").is_some() {
        return Err(reply);
    }
    let caller: Caller = serde_json::from_value(reply).map_err(|e| json!({ "error": e.to_string() }))?;
    let settings = crate::workspace::config_dir().map(|d| crate::settings::load_settings(&d).providers).unwrap_or_default();
    if caller.agent == "qwen" && !settings.qwen_may_call {
        return Err(json!({ "error": "Qwen sessions may not call models (Settings › Providers)" }));
    }
    Ok((settings, caller))
}

/// `tmt start --model <OpenRouter model>`: a whole session on the person's
/// key, billed per request as it works. The same rules as a call: a model
/// agents may use, a Qwen caller only if allowed, and in "Ask me in the app"
/// a card first. A local model costs nothing and passes. See providers.md.
async fn paid_session(app: &AppHandle, tab: &str, data: &Value) -> Result<(), Value> {
    let Some(id) = data.get("model").and_then(Value::as_str) else { return Ok(()) };
    let Some(model) = crate::qwen::parse(&crate::qwen::read_settings()).models.into_iter().find(|m| m.id == id) else { return Ok(()) };
    if !model.base_url.contains("openrouter.ai") {
        return Ok(());
    }
    let (settings, _) = provider_context(app, tab).await?;
    let Some(policy) = settings.models.get(id).filter(|p| p.agents) else {
        return Err(json!({ "error": format!("{} isn't open to agents; the person turns it on in Settings › Providers", model.name) }));
    };
    if policy.makes_images || !policy.tools {
        return Err(json!({ "error": format!("{} can't run a session: it doesn't call tools", model.name) }));
    }
    if settings.daily_limit_usd <= 0.0 {
        return Err(json!({ "error": "the person's daily limit is 0: no paid model runs for agents today" }));
    }
    if settings.mode != "app" {
        return Ok(());
    }
    let priced = crate::providers::catalog(&model.base_url).await.ok().and_then(|c| c.into_iter().find(|c| c.id == id));
    let spent = ledger().map(|l| crate::providers::spent_on(&crate::providers::calls(&l), crate::providers::today())).unwrap_or(0.0);
    let request = json!({
        "kind": "session", "model": id, "name": model.name, "provider": null,
        "prompt": data.get("prompt").and_then(Value::as_str).unwrap_or_default(),
        "images": [], "imageBytes": [], "out": null, "estimate": 0, "maxUsd": null,
        "spentToday": spent, "dailyLimitUsd": settings.daily_limit_usd,
        "usdPerMillion": priced.map(|c| json!({ "in": c.prompt * 1e6, "out": c.completion * 1e6 })),
    });
    let answer = ask_app_for(app, "cli-request", json!({ "tabId": tab, "op": "approve", "data": request }), APPROVAL_TIMEOUT).await;
    if answer.get("allowed").and_then(Value::as_bool) == Some(true) {
        return Ok(());
    }
    let why = answer.get("error").and_then(Value::as_str).unwrap_or("the person declined this session");
    Err(json!({ "error": "denied", "detail": why }))
}

fn ledger() -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|h| crate::providers::ledger_path(&h))
}

/// `tmt models`: the models agents may call, with what they cost.
async fn models(app: &AppHandle, tab: &str) -> Value {
    let (settings, _) = match provider_context(app, tab).await {
        Ok(c) => c,
        Err(e) => return e,
    };
    let listed = crate::qwen::parse(&crate::qwen::read_settings()).models;
    let calls = ledger().map(|p| crate::providers::calls(&p)).unwrap_or_default();
    let mut out = Vec::new();
    for m in listed {
        let Some(policy) = settings.models.get(&m.id).filter(|p| p.agents) else { continue };
        let priced = crate::providers::catalog(&m.base_url).await.ok().and_then(|c| c.into_iter().find(|c| c.id == m.id));
        let past: Vec<f64> = calls.iter().filter(|c| c.model == m.id && c.error.is_none()).map(|c| c.cost).collect();
        let mut row = json!({
            "id": m.id, "name": m.name,
            "makes": if policy.makes_images { "pictures and text" } else { "text" },
            "session": policy.tools && !policy.makes_images,
            "aboutPerCall": crate::providers::estimate(priced.as_ref(), &past, 2000, 0).map(|e| (e * 10000.0).round() / 10000.0),
        });
        if let Some(c) = &priced {
            row["takes"] = json!(c.takes);
            row["usdPerMillionTokens"] = json!({ "in": c.prompt * 1e6, "out": c.completion * 1e6 });
        }
        if !policy.provider.is_empty() {
            row["provider"] = json!(policy.provider);
        }
        out.push(row);
    }
    let spent = crate::providers::spent_on(&calls, crate::providers::today());
    json!({
        "models": out, "mode": settings.mode,
        "spentToday": (spent * 10000.0).round() / 10000.0, "dailyLimitUsd": settings.daily_limit_usd,
    })
}

/// `tmt ask`: one call to one model, on the person's key, within their limit,
/// reading and writing only inside the caller's folder. See providers.rs.
async fn ask_model(app: &AppHandle, tab: &str, data: &Value) -> Value {
    use crate::providers as p;
    let (settings, caller) = match provider_context(app, tab).await {
        Ok(c) => c,
        Err(e) => return e,
    };
    let text = |k: &str| data.get(k).and_then(Value::as_str).map(str::to_string);
    let (Some(id), Some(prompt)) = (text("model"), text("prompt")) else {
        return json!({ "error": "ask needs --model and a prompt" });
    };
    let Some(policy) = settings.models.get(&id).filter(|m| m.agents) else {
        return json!({ "error": format!("{id} isn't a model agents may call; `tmt models` lists them") });
    };
    let qwen = crate::qwen::read_settings();
    let Some(model) = crate::qwen::parse(&qwen).models.into_iter().find(|m| m.id == id) else {
        return json!({ "error": format!("{id} is no longer in the person's models") });
    };
    let Some(key) = crate::qwen::api_key(&qwen, model.env_key.as_deref()) else {
        return json!({ "error": format!("no key for {}; the person adds it in Settings › Providers", model.name) });
    };
    let root = std::path::Path::new(&caller.cwd);
    let mut images = Vec::new();
    for path in data.get("images").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
        match p::input_file(root, std::path::Path::new(path)) {
            Ok(f) => images.push(f),
            Err(e) => return json!({ "error": e }),
        }
    }
    let out = match text("out").map(|o| p::output_file(root, std::path::Path::new(&o))).transpose() {
        Ok(o) => o,
        Err(e) => return json!({ "error": e }),
    };
    let max_usd = data.get("maxUsd").and_then(Value::as_f64);
    let priced = p::catalog(&model.base_url).await.ok().and_then(|c| c.into_iter().find(|c| c.id == id));
    let log = ledger();
    let calls = log.as_deref().map(p::calls).unwrap_or_default();
    let past: Vec<f64> = calls.iter().filter(|c| c.model == id && c.error.is_none()).map(|c| c.cost).collect();
    let Some(estimate) = p::estimate(priced.as_ref(), &past, prompt.len(), images.len()) else {
        return json!({ "error": format!("can't price a call to {id}: the provider's price list didn't answer and it has no calls yet, so the daily limit couldn't hold. Try again later") });
    };
    if let Some(max) = max_usd.filter(|max| estimate > *max) {
        return json!({ "error": format!("this call is about ${estimate:.4}, over --max-usd {max}") });
    }
    let limit = settings.daily_limit_usd;
    let spent_now = || log.as_deref().map(|l| p::spent_on(&p::calls(l), p::today())).unwrap_or(0.0);
    let reservation = match p::reserve(spent_now, estimate, limit) {
        Ok(r) => r,
        Err(e) => return json!({ "error": e }),
    };
    // A provider pinned in Settings › Providers is the person's choice (price,
    // where the data goes): the agent may pick one only where none is.
    let pinned = Some(policy.provider.clone()).filter(|s| !s.is_empty());
    let provider = match (pinned, text("provider")) {
        (Some(pin), Some(asked)) if pin != asked => {
            return json!({ "error": format!("{} is pinned to {pin} in Settings › Providers; leave out --provider", model.name) });
        }
        (pin, asked) => pin.or(asked),
    };
    let relative = |f: &std::path::Path| {
        let base = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        f.strip_prefix(&base).unwrap_or(f).to_string_lossy().replace('\\', "/")
    };
    if settings.mode == "app" {
        let request = json!({
            "model": id, "name": model.name, "provider": provider, "prompt": prompt,
            "images": images.iter().map(|i| relative(&i.path)).collect::<Vec<_>>(),
            "imageBytes": images.iter().map(|i| i.bytes.len()).collect::<Vec<_>>(),
            "out": out.as_deref().map(relative), "estimate": estimate, "maxUsd": max_usd,
            "spentToday": spent_now(), "dailyLimitUsd": limit,
        });
        let answer = ask_app_for(app, "cli-request", json!({ "tabId": tab, "op": "approve", "data": request }), APPROVAL_TIMEOUT).await;
        if answer.get("allowed").and_then(Value::as_bool) != Some(true) {
            let why = answer.get("error").and_then(Value::as_str).unwrap_or("the person declined this call");
            return json!({ "error": "denied", "detail": why });
        }
    }
    let body = match p::body(&p::Request {
        model: &id,
        prompt: &prompt,
        images: &images,
        provider: provider.as_deref(),
        routing: &settings.routing,
        makes_images: policy.makes_images,
        max_tokens: max_usd.and_then(|m| priced.as_ref().and_then(|c| p::max_tokens(c, m, prompt.len()))),
    }) {
        Ok(b) => b,
        Err(e) => return json!({ "error": e }),
    };
    let call_id = format!("{tab}-{}", chrono::Local::now().timestamp_nanos_opt().unwrap_or_default());
    // The sidebar shows the call as it runs, under the session that made it.
    let _ = app.emit("provider-call-start", json!({
        "id": call_id, "session": tab, "model": id, "name": model.name,
        "makesImages": policy.makes_images, "estimate": estimate,
    }));
    let started = std::time::Instant::now();
    let sent = p::send(&model.base_url, &key, &body).await;
    let seconds = (started.elapsed().as_secs_f64() * 10.0).round() / 10.0;
    let mut call = p::Call {
        id: call_id,
        at: chrono::Local::now().to_rfc3339(),
        session: tab.to_string(),
        model: id.clone(),
        name: model.name.clone(),
        provider: provider.clone(),
        seconds,
        prompt: p::prompt_start(&prompt),
        ..Default::default()
    };
    let answer = sent.and_then(|v| p::parse_answer(&v).map_err(|message| p::Failed { message, maybe_billed: true }));
    let reply = match answer {
        Err(f) => {
            // It may have been billed: counted at the estimate, so the limit
            // still holds over a run of timeouts.
            if f.maybe_billed {
                call.cost = estimate;
            }
            call.error = Some(f.message.clone());
            json!({ "error": f.message, "counted_usd": call.cost })
        }
        Ok(a) => {
            call.cost = a.cost.unwrap_or(estimate);
            call.provider = a.provider.clone().or(call.provider);
            let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
            let mut files = Vec::new();
            let mut write_error = None;
            // Each name checked again as it's written: `-2`, `ask-<time>` weren't
            // checked before, and anything may have changed while the call ran.
            let write = |path: &std::path::Path, bytes: &[u8]| {
                p::output_file(root, path).and_then(|path| std::fs::write(&path, bytes).map(|()| path).map_err(|e| e.to_string()))
            };
            for (n, bytes) in a.images.iter().enumerate() {
                let path = p::image_path(root, out.as_deref(), n, &stamp);
                match write(&path, bytes) {
                    Ok(path) => files.push(relative(&path)),
                    Err(e) => write_error = Some(format!("{}: {e}", path.display())),
                }
            }
            if a.images.is_empty() {
                if let Some(path) = &out {
                    match write(path, a.text.as_bytes()) {
                        Ok(path) => files.push(relative(&path)),
                        Err(e) => write_error = Some(format!("{}: {e}", path.display())),
                    }
                }
            }
            call.files = files.clone();
            let mut reply = json!({
                "answer": a.text, "files": files, "cost_usd": call.cost, "seconds": seconds,
                "model": id, "provider": call.provider,
            });
            if a.cost.is_none() {
                reply["cost_note"] = json!("the provider didn't say what it cost; this is the estimate");
            }
            if max_usd.is_some_and(|m| call.cost > m) {
                reply["over_max_usd"] = json!(true);
            }
            if let Some(e) = write_error {
                reply["write_error"] = json!(e);
            }
            reply
        }
    };
    if let Some(l) = &log {
        let _ = p::append(l, &call);
    }
    // Logged, so the money moves from "under way" to "spent" with no gap.
    drop(reservation);
    let _ = app.emit("provider-call", &call);
    reply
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
        // A Stop with background tasks still running: `wait` keeps waiting.
        assert_eq!(turn("tab:status:idle", Some("1 shell")), Some(Turn::Started));
        assert_eq!(turn("tab:status:input", Some("Allow Bash?")), Some(Turn::Asking(Some("Allow Bash?".into()))));
        assert_eq!(
            turn("tab:status:limited", Some("API error: rate_limit")),
            Some(Turn::Asking(Some("API error: rate_limit".into()))),
        );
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
    fn stop_with_background_work_maps_to_watching() {
        let actions = route_message(&msg("t1", "tab:status:idle", Some("1 shell · 2 agents")));
        assert_eq!(
            actions,
            vec![RoutedAction::Status { tab_id: "t1".into(), status: "watching", detail: Some("1 shell · 2 agents".into()) }],
        );
    }

    #[test]
    fn a_limit_maps_to_limited() {
        let actions = route_message(&msg("t1", "tab:status:limited", Some("API error: rate_limit")));
        assert_eq!(
            actions,
            vec![RoutedAction::Status { tab_id: "t1".into(), status: "limited", detail: Some("API error: rate_limit".into()) }],
        );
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
