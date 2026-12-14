//! `tmt start / wait / read`: lets an agent in one session open another
//! session, wait for its turn to end and read its answer — so when Claude
//! hands work to Qwen, the Qwen session is a row you can watch, answer and
//! stop, not a process hidden inside Claude's shell. See docs/features/qwen.md.
//!
//! The same executable is the client (`<exe> start …`, found through the
//! `TMT` env var every agent session gets), and it talks to the running app
//! over the hook pipe, which here answers with one line. The state below is
//! plain Rust; `hook_server.rs` wires it to the pipe and the frontend.

use std::collections::HashMap;
use std::io::{BufRead, Read, Write};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;

/// How a session's turn ended, as `wait` reports it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum Outcome {
    /// The agent finished its turn (Stop hook).
    Done,
    /// It's asking — a permission prompt. Only a person answers those.
    NeedsInput { asking: Option<String> },
    /// Its process is gone.
    Exited,
}

/// What a hook event means for a session's turn.
#[derive(Debug, Clone, PartialEq)]
pub enum Turn {
    /// A prompt was submitted or a tool started: a turn is under way.
    Started,
    Stopped,
    Asking(Option<String>),
    Exited,
}

/// Where a session's agent is, for `tmt send`: text typed into it lands
/// well only when it's at its prompt.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum Phase {
    /// Not reported ready yet: the agent may not be reading input.
    #[default]
    Starting,
    /// At its prompt.
    Idle,
    Working,
    /// A permission prompt is up: typed text would answer it.
    Asking,
    Exited,
}

#[derive(Default)]
struct TabTurn {
    /// How the latest turn ended; `None` while one is under way or none has.
    last: Option<Outcome>,
    phase: Phase,
    waiters: Vec<oneshot::Sender<Outcome>>,
    transcript: Option<String>,
}

/// Per-session turn state, waiters, and in-flight `start` requests. Managed
/// as Tauri state; every method is a short lock, never held across I/O.
#[derive(Default)]
pub struct Cli {
    tabs: Mutex<HashMap<String, TabTurn>>,
    starts: Mutex<HashMap<String, oneshot::Sender<Value>>>,
}

impl Cli {
    /// Records a hook event for `tab`, waking anyone waiting on its turn.
    pub fn observe(&self, tab: &str, turn: Turn) {
        let mut tabs = self.tabs.lock().unwrap();
        let entry = tabs.entry(tab.to_string()).or_default();
        let outcome = match turn {
            Turn::Started => {
                entry.last = None;
                entry.phase = Phase::Working;
                return;
            }
            Turn::Stopped => {
                entry.phase = Phase::Idle;
                Outcome::Done
            }
            Turn::Asking(asking) => {
                entry.phase = Phase::Asking;
                Outcome::NeedsInput { asking }
            }
            Turn::Exited => {
                entry.phase = Phase::Exited;
                Outcome::Exited
            }
        };
        // Handed to whoever is waiting; kept for the next `wait` only if no
        // one took it (a waiter that timed out has dropped its end).
        let mut taken = false;
        for waiter in entry.waiters.drain(..) {
            taken |= waiter.send(outcome.clone()).is_ok();
        }
        entry.last = (!taken || outcome == Outcome::Exited).then_some(outcome);
    }

    /// Makes a session known before it has reported anything — one opened by
    /// `tmt start`, which is waited on before its agent is even up.
    pub fn register(&self, tab: &str) {
        self.tabs.lock().unwrap().entry(tab.to_string()).or_default();
    }

    /// Its agent reported it's up (SessionStart), so it reads input now.
    pub fn ready(&self, tab: &str) {
        let mut tabs = self.tabs.lock().unwrap();
        let entry = tabs.entry(tab.to_string()).or_default();
        if entry.phase == Phase::Starting || entry.phase == Phase::Exited {
            entry.phase = Phase::Idle;
        }
        // Resumed: the exit it reported is over.
        if entry.last == Some(Outcome::Exited) {
            entry.last = None;
        }
    }

    /// Clears the way for `tmt send`: refused unless the agent is at its
    /// prompt. The last turn's end is dropped, so the caller's next `wait`
    /// waits for the turn this text starts, not the one before.
    pub fn prepare_send(&self, tab: &str) -> Result<(), String> {
        let mut tabs = self.tabs.lock().unwrap();
        let entry = tabs.get_mut(tab).ok_or_else(|| format!("unknown session {tab}"))?;
        match entry.phase {
            Phase::Idle => {
                entry.last = None;
                Ok(())
            }
            Phase::Starting => Err("it hasn't started yet; try again in a moment".into()),
            Phase::Working => Err("it's still working; `wait` for it first".into()),
            Phase::Asking => Err("it's asking for permission; the person answers that in the app".into()),
            Phase::Exited => Err("it has exited".into()),
        }
    }

    pub fn set_transcript(&self, tab: &str, path: String) {
        self.tabs.lock().unwrap().entry(tab.to_string()).or_default().transcript = Some(path);
    }

    pub fn transcript(&self, tab: &str) -> Option<String> {
        self.tabs.lock().unwrap().get(tab).and_then(|t| t.transcript.clone())
    }

    /// False only when the agent named a transcript that isn't on disk yet —
    /// a session nobody has written to, which `--resume` can't bring back.
    /// A session whose hooks never reported a path isn't held back by this.
    pub fn has_transcript(&self, tab: &str) -> bool {
        self.transcript(tab).is_none_or(|path| std::path::Path::new(&path).exists())
    }

    /// How the latest turn ended, if it has and no `wait` has been told yet;
    /// else a receiver that gets it when it does. Each end is handed out
    /// once, so a second `wait` waits for the next turn rather than getting
    /// the one already reported. (Exited stays: nothing follows it.) `Err`
    /// for a session this app hasn't heard of — a wrong id would otherwise
    /// wait forever.
    pub fn wait(&self, tab: &str) -> Result<Result<Outcome, oneshot::Receiver<Outcome>>, String> {
        let mut tabs = self.tabs.lock().unwrap();
        let entry = tabs.get_mut(tab).ok_or_else(|| format!("unknown session {tab}"))?;
        if let Some(outcome) = &entry.last {
            let outcome = outcome.clone();
            if outcome != Outcome::Exited {
                entry.last = None;
            }
            return Ok(Ok(outcome));
        }
        let (tx, rx) = oneshot::channel();
        entry.waiters.push(tx);
        Ok(Err(rx))
    }

    pub fn pending_start(&self, id: String) -> oneshot::Receiver<Value> {
        let (tx, rx) = oneshot::channel();
        self.starts.lock().unwrap().insert(id, tx);
        rx
    }

    /// The frontend's answer to a `start` (the new session, or an error).
    pub fn finish_start(&self, id: &str, reply: Value) {
        if let Some(tx) = self.starts.lock().unwrap().remove(id) {
            let _ = tx.send(reply);
        }
    }
}

/// The text of the last assistant message in a transcript, Claude's or
/// Qwen's: Claude keeps it in `message.content[]` (`type: "text"`), Qwen in
/// `message.parts[]` (`text`, with reasoning marked `thought`). A turn that
/// ended on a tool call has no text; the latest one that has text wins.
/// `None` too while the latest prompt has no answer after it yet: the agent
/// reports its turn's end a moment before the answer reaches the file.
pub fn last_reply(transcript: &str) -> Option<String> {
    let found = transcript.lines().rev().find_map(|line| {
        let record: Value = serde_json::from_str(line).ok()?;
        if is_prompt(&record) {
            return Some(None);
        }
        if record.get("type")?.as_str()? != "assistant" {
            return None;
        }
        let message = record.get("message")?;
        let texts: Vec<&str> = if let Some(content) = message.get("content") {
            match content {
                Value::String(s) => vec![s.as_str()],
                Value::Array(items) => items
                    .iter()
                    .filter(|i| i.get("type").and_then(Value::as_str) == Some("text"))
                    .filter_map(|i| i.get("text").and_then(Value::as_str))
                    .collect(),
                _ => vec![],
            }
        } else {
            message
                .get("parts")?
                .as_array()?
                .iter()
                .filter(|p| !p.get("thought").and_then(Value::as_bool).unwrap_or(false))
                .filter_map(|p| p.get("text").and_then(Value::as_str))
                .collect()
        };
        let text = texts.join("\n").trim().to_string();
        (!text.is_empty()).then_some(Some(text))
    });
    found.flatten()
}

/// Something a person (or `tmt send`) typed — not a tool's result, which
/// Claude records as a user message too.
pub(crate) fn is_prompt(record: &Value) -> bool {
    if record.get("type").and_then(Value::as_str) != Some("user")
        || record.get("isMeta").and_then(Value::as_bool) == Some(true)
    {
        return false;
    }
    let Some(message) = record.get("message") else { return false };
    match message.get("content").or_else(|| message.get("parts")) {
        Some(Value::String(_)) => true,
        Some(Value::Array(items)) => items.iter().any(|i| {
            i.get("type").and_then(Value::as_str) == Some("text") || (i.get("type").is_none() && i.get("text").is_some())
        }),
        _ => false,
    }
}

const USAGE: &str = "\
usage: \"$TMT\" start [--agent claude|qwen] [--model ID] [--branch] [--name NAME] <prompt… | ->
       \"$TMT\" wait <session> [--timeout SECONDS]
       \"$TMT\" read <session>
       \"$TMT\" send <session> <text… | ->

start  opens a session beside this one (same project) and submits the prompt;
       `-` reads it from stdin. --branch runs it in a worktree of its own.
       Prints {\"session\": id, \"branch\": …, \"cwd\": …}.
wait   blocks until that session's turn ends. Prints {\"outcome\": \"done\" |
       \"needs_input\" | \"exited\" | \"timeout\", …}. needs_input means a
       permission prompt: the person answers it in the app. Each turn's end is
       reported once; waiting again waits for the next. --timeout defaults to
       3600 seconds.
read   prints the session's last answer.
send   types a follow-up into that session and submits it — only while it's
       at its prompt (not working, not asking). `wait` again for its answer.";

/// How long `wait` waits unless told otherwise. A turn whose end never
/// arrives (a hook that didn't run) must not hold the caller forever.
pub const DEFAULT_WAIT_SECS: u64 = 3600;

/// The client: parses the command line into one request for the pipe.
fn request(args: &[String]) -> Result<(&'static str, Value), String> {
    let (verb, rest) = args.split_first().ok_or(USAGE)?;
    match verb.as_str() {
        "start" => {
            let (mut agent, mut model, mut name, mut branch) = ("claude".to_string(), None, None, false);
            let mut words: Vec<String> = Vec::new();
            let mut it = rest.iter();
            while let Some(a) = it.next() {
                match a.as_str() {
                    "--agent" => agent = it.next().cloned().ok_or("--agent needs a value")?,
                    "--model" => model = Some(it.next().cloned().ok_or("--model needs a value")?),
                    "--name" => name = Some(it.next().cloned().ok_or("--name needs a value")?),
                    "--branch" => branch = true,
                    _ => words.push(a.clone()),
                }
            }
            if agent != "claude" && agent != "qwen" {
                return Err(format!("unknown agent {agent} (claude or qwen)"));
            }
            let prompt = if words == ["-"] {
                let mut s = String::new();
                std::io::stdin().read_to_string(&mut s).map_err(|e| e.to_string())?;
                s
            } else {
                words.join(" ")
            };
            if prompt.trim().is_empty() {
                return Err("start needs a prompt".into());
            }
            Ok(("cli:start", json!({ "agent": agent, "model": model, "name": name, "branch": branch, "prompt": prompt })))
        }
        "wait" => {
            let (session, timeout) = match rest {
                [session] => (session, DEFAULT_WAIT_SECS),
                [session, flag, secs] | [flag, secs, session] if flag == "--timeout" => {
                    (session, secs.parse::<u64>().map_err(|_| "--timeout needs a number of seconds")?)
                }
                _ => return Err("wait needs a session id".into()),
            };
            Ok(("cli:wait", json!({ "session": session, "timeout": timeout })))
        }
        "send" => {
            let (session, words) = rest.split_first().ok_or("send needs a session id and the text")?;
            let text = if words == ["-"] {
                let mut s = String::new();
                std::io::stdin().read_to_string(&mut s).map_err(|e| e.to_string())?;
                s
            } else {
                words.join(" ")
            };
            if text.trim().is_empty() {
                return Err("send needs the text".into());
            }
            Ok(("cli:send", json!({ "session": session, "text": text })))
        }
        "read" => {
            let [session] = rest else { return Err("read needs a session id".into()) };
            Ok(("cli:read", json!({ "session": session })))
        }
        _ => Err(USAGE.into()),
    }
}

/// Entry point for `<exe> start|wait|read …`. Returns the exit code.
pub fn run(args: &[String]) -> i32 {
    let (Ok(tab), Ok(pipe)) = (std::env::var("TOO_MANY_TERMINALS_TAB_ID"), std::env::var("TOO_MANY_TERMINALS_PIPE")) else {
        eprintln!("tmt: only works inside a Too Many Terminals session");
        return 2;
    };
    let (event, data) = match request(args) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("{e}");
            return 2;
        }
    };
    let line = json!({ "tabId": tab, "event": event, "data": data.to_string() }).to_string();
    match exchange(&pipe, &line) {
        Ok(reply) => {
            let reply: Value = serde_json::from_str(&reply).unwrap_or(Value::Null);
            if let Some(error) = reply.get("error").and_then(Value::as_str) {
                eprintln!("tmt: {error}");
                return 1;
            }
            match reply.get("text").and_then(Value::as_str) {
                Some(text) => println!("{text}"),
                None => println!("{reply}"),
            }
            0
        }
        Err(e) => {
            eprintln!("tmt: can't reach the app: {e}");
            1
        }
    }
}

/// One request line out, one reply line back.
fn exchange(pipe: &str, line: &str) -> std::io::Result<String> {
    #[cfg(windows)]
    let stream = std::fs::OpenOptions::new().read(true).write(true).open(pipe)?;
    #[cfg(not(windows))]
    let stream = std::os::unix::net::UnixStream::connect(pipe)?;
    let mut writer = &stream;
    writeln!(writer, "{line}")?;
    writer.flush()?;
    let mut reply = String::new();
    std::io::BufReader::new(&stream).read_line(&mut reply)?;
    // No line at all: the app went away before answering. Not a success.
    if reply.trim().is_empty() {
        return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "the app closed before answering"));
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn a_session_has_a_transcript_once_its_file_exists() {
        let cli = Cli::default();
        assert!(cli.has_transcript("unknown"), "no path reported: not held back");

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        cli.set_transcript("t", path.to_string_lossy().into_owned());
        assert!(!cli.has_transcript("t"), "named but not written yet");
        std::fs::write(&path, "{}\n").unwrap();
        assert!(cli.has_transcript("t"));
    }

    #[test]
    fn a_turn_ends_for_the_waiter_however_it_ends() {
        let cli = Cli::default();
        assert!(cli.wait("nope").is_err(), "an unknown session is an error, not a hang");

        cli.register("q");
        let Ok(Err(mut rx)) = cli.wait("q") else { panic!("should wait") };
        cli.observe("q", Turn::Started);
        assert!(rx.try_recv().is_err());
        cli.observe("q", Turn::Stopped);
        assert_eq!(rx.try_recv(), Ok(Outcome::Done));

        // That end was handed to the waiter; the next wait waits for a new one.
        let Ok(Err(gone)) = cli.wait("q") else { panic!("an end already reported is not reported again") };
        drop(gone); // as a wait that timed out does
        cli.observe("q", Turn::Started);
        cli.observe("q", Turn::Stopped);
        // Ended before anyone waited: answered at once, and only once.
        assert_eq!(cli.wait("q").unwrap().unwrap(), Outcome::Done);
        let Ok(Err(mut rx)) = cli.wait("q") else { panic!("the next wait waits for the next turn") };
        cli.observe("q", Turn::Asking(Some("Allow edit?".into())));
        assert_eq!(rx.try_recv(), Ok(Outcome::NeedsInput { asking: Some("Allow edit?".into()) }));
        cli.observe("q", Turn::Exited);
        assert_eq!(cli.wait("q").unwrap().unwrap(), Outcome::Exited);
        // Resumed: waiting is for its next turn, not the exit before.
        cli.ready("q");
        let Ok(Err(_)) = cli.wait("q") else { panic!("a resumed session isn't exited") };
    }

    #[test]
    fn a_follow_up_goes_in_only_while_the_agent_is_at_its_prompt() {
        let cli = Cli::default();
        assert!(cli.prepare_send("nope").is_err());
        cli.register("q");
        assert!(cli.prepare_send("q").is_err(), "not up yet");
        cli.ready("q");
        assert_eq!(cli.prepare_send("q"), Ok(()));

        cli.observe("q", Turn::Started);
        assert!(cli.prepare_send("q").unwrap_err().contains("working"));
        cli.observe("q", Turn::Asking(None));
        assert!(cli.prepare_send("q").unwrap_err().contains("permission"), "text would answer the prompt");
        cli.observe("q", Turn::Started);
        cli.observe("q", Turn::Stopped);
        // Nobody waited for that end. Sending drops it, so the next wait is
        // for the answer to this text, not the one before.
        assert_eq!(cli.prepare_send("q"), Ok(()));
        let Ok(Err(_)) = cli.wait("q") else { panic!("the old end must not answer the new wait") };

        cli.observe("q", Turn::Exited);
        assert!(cli.prepare_send("q").unwrap_err().contains("exited"));
        cli.ready("q"); // resumed
        assert_eq!(cli.prepare_send("q"), Ok(()));
    }

    #[test]
    fn a_start_reply_reaches_its_request() {
        let cli = Cli::default();
        let mut rx = cli.pending_start("r1".into());
        cli.finish_start("r2", json!({ "x": 1 }));
        assert!(rx.try_recv().is_err());
        cli.finish_start("r1", json!({ "session": "t9" }));
        assert_eq!(rx.try_recv().unwrap()["session"], "t9");
    }

    #[test]
    fn last_reply_reads_qwen_and_claude_transcripts() {
        let qwen = [
            r#"{"type":"user","message":{"role":"user","parts":[{"text":"hi"}]}}"#,
            r#"{"type":"assistant","message":{"role":"model","parts":[{"text":"thinking…","thought":true},{"text":"ok"}]}}"#,
            r#"{"type":"system","subtype":"ui_telemetry"}"#,
        ]
        .join("\n");
        assert_eq!(last_reply(&qwen).as_deref(), Some("ok"));

        let claude = [
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Looking."},{"type":"tool_use","name":"Read"}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result"}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Done: 3 files."}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"}]}}"#,
        ]
        .join("\n");
        assert_eq!(last_reply(&claude).as_deref(), Some("Done: 3 files."));
        assert_eq!(last_reply("not json\n"), None);

        // A follow-up whose answer hasn't reached the file: not the old answer.
        let pending = format!("{claude}\n{}", r#"{"type":"user","message":{"content":"now two"}}"#);
        assert_eq!(last_reply(&pending), None);
        let meta = format!("{claude}\n{}", r#"{"type":"user","isMeta":true,"message":{"content":"caveat"}}"#);
        assert_eq!(last_reply(&meta).as_deref(), Some("Done: 3 files."));
        let qwen_pending = format!("{qwen}\n{}", r#"{"type":"user","message":{"role":"user","parts":[{"text":"more"}]}}"#);
        assert_eq!(last_reply(&qwen_pending), None);
    }

    #[test]
    fn the_command_line_becomes_one_request() {
        let (event, data) = request(&s(&["start", "--agent", "qwen", "--branch", "summarize", "the", "logs"])).unwrap();
        assert_eq!(event, "cli:start");
        assert_eq!(data["agent"], "qwen");
        assert_eq!(data["branch"], true);
        assert_eq!(data["prompt"], "summarize the logs");
        assert_eq!(request(&s(&["wait", "t1"])).unwrap(), ("cli:wait", json!({ "session": "t1", "timeout": 3600 })));
        assert_eq!(request(&s(&["wait", "t1", "--timeout", "90"])).unwrap().1["timeout"], 90);
        assert!(request(&s(&["wait", "t1", "--timeout", "soon"])).is_err());
        assert_eq!(
            request(&s(&["send", "t1", "now", "fix", "it"])).unwrap(),
            ("cli:send", json!({ "session": "t1", "text": "now fix it" }))
        );
        assert!(request(&s(&["send", "t1"])).is_err());
        assert!(request(&s(&["start", "--agent", "gpt", "x"])).is_err());
        assert!(request(&s(&["start"])).is_err());
        assert!(request(&s(&["read"])).is_err());
        assert!(request(&s(&["frobnicate"])).is_err());
    }
}
