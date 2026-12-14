//! The session recap: a small model turns a transcript into a short JSON
//! summary — what's happening, what's done, what waits on the user — kept
//! per session so a long run can be picked back up. Plain Rust, no Tauri
//! types; the commands layer wires this up.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::cli::is_prompt;
use crate::session_history::encode_project_dir;

/// Claude Code's own recaps end with this; the recap shows the text without it.
const RECAP_SUFFIX: &str = " (turn off recaps in /config)";
/// Hard cap on `build_prompt`'s output, in chars.
const PROMPT_BUDGET: usize = 24_000;
/// Reanalyze reads the whole session, so it gets more: ~12-15K tokens, about
/// a cent and a half on Haiku, seconds on a local model.
const FULL_BUDGET: usize = 48_000;
/// One char of slack so the finished prompt is strictly under the budget.
const MARGIN: usize = 1;
/// Each turn's prompt and answer are cut to this before the budget is spent,
/// so a long session shows every turn, briefly, rather than only its newest
/// ones whole: Reanalyze exists to see where the session drifted, which needs
/// the old turns too.
const PROMPT_CAP: usize = 400;
const ANSWER_CAP: usize = 600;
/// Hard cap on `brief_prompt`'s output, in chars.
const BRIEF_BUDGET: usize = 40_000;
/// A topic's turns are shown more fully in a brief than in a recap prompt:
/// the brief is the new session's whole starting point.
const BRIEF_QUESTION_CAP: usize = 1500;
const BRIEF_ANSWER_CAP: usize = 2500;
/// How many of the session's last turns a brief sees besides the topic's own.
const BRIEF_LATEST: usize = 3;
/// How many turns right after a topic's range a brief shows fuller.
const BRIEF_AFTER: usize = 3;

/// One user prompt with everything the agent did before the next one: the
/// answer text (not thoughts) and the tools it called, each at most once,
/// in order.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub prompt: String,
    pub answer: String,
    pub tools: Vec<String>,
}

/// Claude Code's own "away summary" — what it wrote when the user stepped
/// away — located in the transcript and reduced.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AwaySummary {
    pub text: String,
    pub at: String,
    /// How many prompts came before it.
    pub turn: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TopicStatus {
    Open,
    Done,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Topic {
    pub title: String,
    pub status: TopicStatus,
    pub from_turn: usize,
    pub to_turn: usize,
}

/// The recap itself. `turns`, `model` and `at` are filled in by
/// `parse_recap` from the caller's knowledge, never from the model.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Recap {
    pub now: String,
    pub done: Vec<String>,
    pub how: String,
    pub yours: String,
    pub topics: Vec<Topic>,
    pub turns: usize,
    pub model: String,
    pub at: String,
}

/// Splits a transcript into one `Turn` per user prompt (Claude's or Qwen's —
/// `is_prompt` knows both). Assistant text after a prompt belongs to that
/// turn; thoughts and tool results never do.
pub fn turns(transcript: &str) -> Vec<Turn> {
    let mut out: Vec<Turn> = Vec::new();
    for line in transcript.lines() {
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if is_turn(&record) {
            out.push(Turn {
                prompt: prompt_text(&record),
                answer: String::new(),
                tools: Vec::new(),
            });
            continue;
        }
        let Some(turn) = out.last_mut() else { continue };
        if record.get("type").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        let msg = message(&record);
        if let Some(content) = msg.get("content") {
            // Claude Code: a string, or blocks of text and tool calls.
            match content {
                Value::String(text) => push_answer(&mut turn.answer, text),
                Value::Array(items) => {
                    for item in items {
                        match item.get("type").and_then(Value::as_str) {
                            Some("text") => push_answer(&mut turn.answer, item.get("text").and_then(Value::as_str).unwrap_or_default()),
                            Some("tool_use") => push_tool(&mut turn.tools, item.get("name").and_then(Value::as_str).unwrap_or_default()),
                            _ => {}
                        }
                    }
                }
                _ => {}
            }
        } else if let Some(parts) = msg.get("parts").and_then(Value::as_array) {
            // Qwen Code: parts of thought-marked text, function calls, and
            // function results (the last contribute nothing here).
            for part in parts {
                if let Some(name) = part.get("functionCall").and_then(|c| c.get("name")).and_then(Value::as_str) {
                    push_tool(&mut turn.tools, name);
                } else if !part.get("thought").and_then(Value::as_bool).unwrap_or(false) {
                    push_answer(&mut turn.answer, part.get("text").and_then(Value::as_str).unwrap_or_default());
                }
            }
        }
    }
    out
}

/// A prompt the person typed. `is_prompt` also lets through what Claude Code
/// records as a user message without anyone typing it: a compaction summary,
/// a background task's notice, an interrupt marker, a slash command and its
/// output. Counted as turns they'd make a recap look stale for nothing, and a
/// compaction summary would eat the prompt's budget.
fn is_turn(record: &Value) -> bool {
    if !is_prompt(record) || record.get("isCompactSummary").and_then(Value::as_bool) == Some(true) {
        return false;
    }
    let text = prompt_text(record);
    !crate::session_history::looks_synthetic(&text) && !text.starts_with("[Request interrupted")
}

/// The text of a prompt record — Claude's `message.content` (a string or text
/// blocks) or Qwen's `message.parts`.
fn prompt_text(record: &Value) -> String {
    match message(record).get("content").or_else(|| message(record).get("parts")) {
        Some(Value::String(text)) => text.trim().to_string(),
        Some(Value::Array(items)) => items
            .iter()
            .filter(|i| i.get("type").and_then(Value::as_str) == Some("text") || (i.get("type").is_none() && i.get("text").is_some()))
            .filter_map(|i| i.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string(),
        _ => String::new(),
    }
}

fn message(record: &Value) -> &Value {
    record.get("message").unwrap_or(&Value::Null)
}

fn push_answer(answer: &mut String, text: &str) {
    let text = text.trim();
    if text.is_empty() {
        return;
    }
    if !answer.is_empty() {
        answer.push('\n');
    }
    answer.push_str(text);
}

fn push_tool(tools: &mut Vec<String>, name: &str) {
    if name.is_empty() || tools.iter().any(|t| t == name) {
        return;
    }
    tools.push(name.to_string());
}

/// The LAST `away_summary` record Claude Code wrote into the transcript,
/// without its "turn off recaps" suffix, and how many prompts preceded it.
#[cfg(test)]
pub fn away_summary(transcript: &str) -> Option<AwaySummary> {
    scan(transcript).1
}

/// How many turns the transcript has, and its last away summary — one pass,
/// for the cheap read the tab strip makes on every turn end.
pub fn scan(transcript: &str) -> (usize, Option<AwaySummary>) {
    let mut found: Option<AwaySummary> = None;
    let mut prompts = 0usize;
    for line in transcript.lines() {
        let Ok(record) = serde_json::from_str::<Value>(line) else { continue };
        if is_turn(&record) {
            prompts += 1;
        } else if record.get("type").and_then(Value::as_str) == Some("system")
            && record.get("subtype").and_then(Value::as_str) == Some("away_summary")
        {
            let text = record.get("content").and_then(Value::as_str).unwrap_or_default();
            found = Some(AwaySummary {
                text: text.strip_suffix(RECAP_SUFFIX).unwrap_or(text).trim().to_string(),
                at: record.get("timestamp").and_then(Value::as_str).unwrap_or_default().to_string(),
                turn: prompts,
            });
        }
    }
    (prompts, found)
}

/// What the recap is written in: the language picked in Settings, or else the
/// one the person writes in — shown by a line of theirs, quoted. "The
/// language of the USER lines" alone was followed one recap and not the next
/// (Haiku, a Russian session: titles came back in English); a sample isn't
/// misread.
fn language_rule(language: &str, turns: &[Turn]) -> String {
    if !language.trim().is_empty() {
        return language.trim().to_string();
    }
    let sample = turns.iter().rev().map(|t| t.prompt.trim()).find(|p| p.chars().filter(|c| c.is_alphabetic()).count() >= 12);
    match sample {
        Some(p) => format!(
            "the same language as this line the user wrote: \"{}\" — not the assistant's language, even where \
             the session is full of English terms. Every value and every topic title in that language; only \
             names stay as they are (OpenRouter, Fork, file and function names). If the recap so far is in \
             another language, translate it",
            clip(&p.replace(['\n', '"'], " "), 160).trim()
        ),
        None => "the language of the USER lines below, not the assistant's".to_string(),
    }
}

/// The instruction for a small model to (re)write the recap. With no
/// `previous` (or `full`), every turn is shown; otherwise the previous recap
/// goes in as JSON and only the turns after it, so the model updates instead
/// of redoing. The whole prompt stays under [`PROMPT_BUDGET`] chars: newest
/// turns are kept whole first, and the turn that no longer fits whole is
/// clipped.
/// `language` is the one picked in Settings (`"Russian"`), or empty for the
/// language the user writes in.
pub fn build_prompt(previous: Option<&Recap>, turns: &[Turn], full: bool, language: &str) -> String {
    let previous = if full { None } else { previous };
    let start = previous.map_or(0, |p| p.turns.min(turns.len()));

    let lang = language_rule(language, turns);
    let mut out = format!(
        "You keep a short recap of a coding session so it can be picked back up \
         later. Write every value (now, each done item, how, yours and every topic title) in {lang}. Reply with ONLY \
         a JSON object — no markdown fences, no text around it — with exactly these \
         keys:\n\
         \"now\": one line, at most 80 chars, what the session is doing right now.\n\
         \"done\": at most 3 short items, what was achieved.\n\
         \"how\": at most 2 sentences, how the result works now.\n\
         \"yours\": a question or decision the assistant last asked the user for and \
         didn't get yet; \"\" if it isn't waiting on the user. Never the assistant's \
         own next step.\n\
         \"topics\": the separate questions or threads the user raised, at most 8 \
         (fold small side questions into the thread they belong to) — an array of \
         {{\"title\": at most 40 chars, \"status\": \"open\"/\"done\", \"fromTurn\": \
         first turn it spans, \"toTurn\": last turn it spans}}.\n",
    );

    match previous {
        Some(prev) => {
            out.push_str("\nThe recap so far, to update (JSON): ");
            out.push_str(&serde_json::to_string(prev).unwrap_or_default());
            out.push('\n');
        }
        None => out.push_str("\nSummarise the whole session.\n"),
    }

    out.push_str("\nTurns, numbered from 1:\n");

    let whole_session = previous.is_none();
    let mut budget = (if whole_session { FULL_BUDGET } else { PROMPT_BUDGET }).saturating_sub(out.chars().count() + MARGIN);
    // Every turn gets an even share, so a long session shows all its turns,
    // shorter, rather than its newest ones only: the old ones hold the topics
    // it drifted away from. The question gets 2/5 of a share — it names the
    // topic — the answer the rest.
    let shown = turns.len() - start;
    let share = if shown == 0 { 0 } else { (budget / shown).saturating_sub(40) };
    let prompt_cap = PROMPT_CAP.min((share * 2 / 5).max(60));
    let answer_cap = ANSWER_CAP.min(share.saturating_sub(prompt_cap));
    let mut sections: Vec<String> = Vec::new();
    for (idx, turn) in turns[start..].iter().enumerate().rev() {
        let tools = if turn.tools.is_empty() { String::new() } else { format!(" (used {})", turn.tools.join(", ")) };
        let head = format!("Turn {}{tools}\nUSER: ", start + idx + 1);
        let (prompt, answer) = (clip(&turn.prompt, prompt_cap), clip(&turn.answer, answer_cap));
        let whole = head.chars().count() + prompt.chars().count() + 13 + answer.chars().count() + 1;
        if whole <= budget {
            budget -= whole;
            sections.push(format!("{head}{prompt}\nASSISTANT: {answer}\n"));
        } else {
            // Only room for a clipped version of this turn; older turns are
            // dropped whole.
            if budget > 14 + head.chars().count() {
                let room = budget - head.chars().count() - 14;
                sections.push(format!(
                    "{head}{}\nASSISTANT: {}\n",
                    clip(&turn.prompt, room / 2),
                    clip(&turn.answer, room - room / 2),
                ));
            }
            break;
        }
    }
    sections.reverse();
    out.push_str(&sections.concat());
    out
}

/// The instruction for a small model to write the FIRST MESSAGE of a new
/// coding session that continues only `topic`: the topic's title and turn
/// range, the whole recap as JSON for context, and every turn of the session, the topic's own and the last few fuller (up to
/// [`BRIEF_QUESTION_CAP`]/[`BRIEF_ANSWER_CAP`] chars), the rest shortened;
/// under [`BRIEF_BUDGET`] chars in all. `language` works as in
/// `build_prompt`: the one picked in Settings, or empty for the language the
/// user writes in.
pub fn brief_prompt(recap: &Recap, topic: &Topic, turns: &[Turn], language: &str) -> String {
    let lang = language_rule(language, turns);
    let mut out = format!(
        "A coding session covered several topics; a new session will continue only ONE of them. Write that new \
         session's FIRST MESSAGE in {lang}: a handover from the previous session's assistant to the next agent. \
         It is a continuation: the agent must not ask the user what this message already says, and should look \
         things up in the repository itself. Plain text, no JSON, at most 2500 chars, in four short parts:\n\
         DONE — what was found and done, with exact names: files, functions, commands, versions, commits, numbers.\n\
         DECIDED — what was decided, and what was tried and rejected, so it isn't redone.\n\
         OPEN — what is still unsolved in this topic.\n\
         NEXT — the next concrete step.\n\
         Describe the topic as it stands at the END of the session: the latest turns below may have moved it on \
         since its own turns. End with: work only on this topic.\n\
         \n\
         The topic: \"{}\", spans turns {}-{}.\n",
        topic.title, topic.from_turn, topic.to_turn,
    );
    out.push_str("\nThe whole recap, for context (JSON): ");
    out.push_str(&serde_json::to_string(recap).unwrap_or_default());
    out.push('\n');
    out.push_str(
        "\nThe whole session, numbered from 1. Turns marked [topic] are the topic's own, [right after] \
         follow it (its results often land there) and [latest] are the session's last ones: those are shown fuller, the rest shortened. Work on a topic often goes on in \
         turns the recap didn't file under it, so read them all.\n",
    );

    // Every turn, so the brief doesn't hang on how well the recap drew the
    // topic's range (a judged run showed it drawn one turn wide, its results
    // two turns later missed). The topic's turns and the last few share 60%
    // of the budget, the rest 40%: an even share within each.
    let total = turns.len();
    let start = topic.from_turn.saturating_sub(1).min(total);
    let end = topic.to_turn.min(total);
    let latest = total.saturating_sub(BRIEF_LATEST).max(start);
    // The turns right after a topic's range are where its results tend to
    // land (the recap files a turn under the question, not the answer to it).
    let after = end..(end + BRIEF_AFTER).min(total);
    let focus = |i: usize| (start..end).contains(&i) || after.contains(&i) || i >= latest;
    let budget = BRIEF_BUDGET.saturating_sub(out.chars().count() + MARGIN);
    let focused = (0..total).filter(|&i| focus(i)).count();
    let others = total - focused;
    let focus_budget = if others == 0 { budget } else { budget * 3 / 5 };
    let caps = |group_budget: usize, n: usize, q_max: usize, a_max: usize| {
        let share = if n == 0 { 0 } else { (group_budget / n).saturating_sub(50) };
        let q = q_max.min((share * 2 / 5).max(60));
        (q, a_max.min(share.saturating_sub(q)))
    };
    let (fq, fa) = caps(focus_budget, focused, BRIEF_QUESTION_CAP, BRIEF_ANSWER_CAP);
    let (oq, oa) = caps(budget - focus_budget, others, 400, 600);
    let mut sections: Vec<String> = Vec::new();
    for (idx, turn) in turns.iter().enumerate() {
        let mark = if (start..end).contains(&idx) {
            " [topic]"
        } else if after.contains(&idx) {
            " [right after]"
        } else if idx >= latest {
            " [latest]"
        } else {
            ""
        };
        let (q, a) = if focus(idx) { (fq, fa) } else { (oq, oa) };
        let tools = if turn.tools.is_empty() { String::new() } else { format!(" (used {})", turn.tools.join(", ")) };
        sections.push(format!("Turn {}{mark}{tools}\nUSER: {}\nASSISTANT: {}\n", idx + 1, clip(&turn.prompt, q), clip(&turn.answer, a)));
    }
    out.push_str(&sections.concat());
    out
}

/// What a brief ends with, from facts rather than the model: where the
/// earlier session's transcript is, so the new one can read more of it.
pub fn brief_footer(transcript: &Path, topic: &Topic) -> String {
    format!(
        "\n\n(Earlier session: {}, turns {}-{} — read it if you need more.)",
        transcript.display(), topic.from_turn, topic.to_turn
    )
}

/// An answer cut off mid-JSON (the model hit its token limit, usually deep in
/// `topics`): the longest prefix that ends after a complete topic or field,
/// closed. Keeps `now`, `done`, `how` and the topics that made it whole.
fn repair(cut: &str) -> Option<Value> {
    for (i, _) in cut.char_indices().rev().filter(|&(_, c)| c == '}' || c == ']' || c == '"') {
        let head = cut[..=i].trim_end_matches(',');
        for tail in ["}", "]}", "}]}", "\"}", "\"]}", "\"}]}"] {
            if let Ok(v @ Value::Object(_)) = serde_json::from_str::<Value>(&format!("{head}{tail}")) {
                return Some(v);
            }
        }
    }
    None
}

/// `text` cut to `max` chars at a word, with an ellipsis when it was cut.
fn shorten(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_string();
    }
    let head: String = text.chars().take(max - 1).collect();
    let cut = head.rfind(' ').filter(|&i| i > max / 2).unwrap_or(head.len());
    format!("{}…", head[..cut].trim_end())
}

fn clip(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}

/// Reads a model's answer into a `Recap`. Tolerant: everything from the first
/// `{` to the last `}` is taken (fences and chat around it are ignored),
/// missing keys default, `now` is clamped to 80 chars and `done` to 3 items.
/// `turns`, `model` and `at` come from the caller, never the model.
pub fn parse_recap(raw: &str, turns: usize, model: &str, at: &str) -> Option<Recap> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    if end <= start {
        return None;
    }
    let value: Value = serde_json::from_str(&raw[start..=end]).ok().or_else(|| repair(&raw[start..]))?;

    let topics = value
        .get("topics")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|t| {
                    // A topic with no turns can't be found or forked: dropped.
                    let from_turn = t.get("fromTurn").and_then(Value::as_u64)? as usize;
                    Some(Topic {
                        title: t.get("title").and_then(Value::as_str)?.to_string(),
                        status: if t.get("status").and_then(Value::as_str) == Some("done") {
                            TopicStatus::Done
                        } else {
                            TopicStatus::Open
                        },
                        from_turn,
                        to_turn: t.get("toTurn").and_then(Value::as_u64).map_or(from_turn, |n| n as usize),
                    })
                })
                .take(12)
                .collect()
        })
        .unwrap_or_default();

    Some(Recap {
        now: shorten(value.get("now").and_then(Value::as_str).unwrap_or_default(), 80),
        done: value
            .get("done")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).take(3).collect())
            .unwrap_or_default(),
        how: value.get("how").and_then(Value::as_str).unwrap_or_default().to_string(),
        yours: value.get("yours").and_then(Value::as_str).unwrap_or_default().to_string(),
        topics,
        turns,
        model: model.to_string(),
        at: at.to_string(),
    })
}

/// Where an agent keeps this session's transcript. Claude Code writes
/// `claude_root/<encoded cwd>/<id>.jsonl`; Qwen Code writes
/// `qwen_root/<encoded cwd, lowercased>/chats/<id>.jsonl`.
pub fn transcript_path(agent: &str, cwd: &str, session_id: &str, claude_root: &Path, qwen_root: &Path) -> PathBuf {
    let encoded = encode_project_dir(cwd);
    match agent {
        "qwen" => qwen_root.join(encoded.to_lowercase()).join("chats").join(format!("{session_id}.jsonl")),
        _ => claude_root.join(encoded).join(format!("{session_id}.jsonl")),
    }
}

/// A session id that is safe as a file name: an agent's UUID, never a path.
pub fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Writes the recap to `<dir>/<session_id>.json`, creating `dir` if needed.
pub fn save(dir: &Path, session_id: &str, recap: &Recap) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    fs::write(dir.join(format!("{session_id}.json")), serde_json::to_string_pretty(recap)?)
}

/// The stored recap for a session, if there is one.
pub fn load(dir: &Path, session_id: &str) -> Option<Recap> {
    serde_json::from_str(&fs::read_to_string(dir.join(format!("{session_id}.json"))).ok()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_read_claude_transcripts() {
        let transcript = [
            r#"{"type":"user","message":{"content":"fix the bug"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"On it."},{"type":"tool_use","name":"Read"},{"type":"tool_use","name":"Read"},{"type":"tool_use","name":"Edit"}]}}"#,
            r#"{"type":"user","isMeta":true,"message":{"content":"caveat"}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"x"}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Fixed."}]}}"#,
            r#"{"type":"user","message":{"content":"next"}}"#,
        ]
        .join("\n");
        let got = turns(&transcript);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].prompt, "fix the bug");
        assert_eq!(got[0].answer, "On it.\nFixed.");
        assert_eq!(got[0].tools, vec!["Read".to_string(), "Edit".to_string()]);
        assert_eq!(got[1].prompt, "next");
        assert_eq!(got[1].answer, "");
    }

    #[test]
    fn turns_read_qwen_transcripts() {
        let transcript = [
            r#"{"type":"user","message":{"role":"user","parts":[{"text":"hello"}]}}"#,
            r#"{"type":"assistant","message":{"role":"model","parts":[{"text":"thinking hard","thought":true},{"text":"Hi! "},{"functionCall":{"name":"ls","args":{}}}]}}"#,
            r#"{"type":"assistant","message":{"role":"model","parts":[{"functionResponse":{"name":"ls","response":{}}},{"text":"There."}]}}"#,
        ]
        .join("\n");
        let got = turns(&transcript);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].prompt, "hello");
        assert_eq!(got[0].answer, "Hi!\nThere.");
        assert_eq!(got[0].tools, vec!["ls".to_string()]);
    }

    #[test]
    fn the_away_summary_is_the_last_one_and_loses_its_suffix() {
        let transcript = [
            r#"{"type":"user","message":{"content":"p1"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"a1"}]}}"#,
            r#"{"type":"system","subtype":"away_summary","content":"First (turn off recaps in /config)","timestamp":"2026-01-01T00:00:00Z"}"#,
            r#"{"type":"user","message":{"content":"p2"}}"#,
            r#"{"type":"system","subtype":"away_summary","content":"Second (turn off recaps in /config)","timestamp":"2026-01-02T00:00:00Z"}"#,
        ]
        .join("\n");
        let got = away_summary(&transcript).expect("a summary");
        assert_eq!(got.text, "Second");
        assert_eq!(got.at, "2026-01-02T00:00:00Z");
        assert_eq!(got.turn, 2);
        assert!(away_summary("no records here").is_none());
    }

    #[test]
    fn build_prompt_updates_incrementally_and_stays_under_budget() {
        let previous = Recap { turns: 1, ..Default::default() };
        let turns = vec![
            Turn { prompt: "first".into(), answer: "old answer".into(), tools: vec![] },
            Turn { prompt: "second".into(), answer: "x".repeat(50_000), tools: vec![] },
        ];
        let prompt = build_prompt(Some(&previous), &turns, false, "");
        assert!(prompt.chars().count() < 24_000, "{} chars", prompt.chars().count());
        assert!(prompt.contains("Turn 2"), "the new turn must be there");
        assert!(!prompt.contains("Turn 1"), "the old turn must not be re-shown");
        assert!(prompt.contains("\"turns\":1"), "the previous recap goes in as JSON");
        assert!(prompt.contains("second"));
        assert!(!prompt.contains("old answer"));
    }

    #[test]
    fn build_prompt_full_ignores_the_previous_recap() {
        let turns = vec![
            Turn { prompt: "one".into(), answer: "uno".into(), tools: vec![] },
            Turn { prompt: "two".into(), answer: "dos".into(), tools: vec![] },
        ];
        assert!(build_prompt(None, &turns, false, "").contains("Turn 1"));
        let forced = build_prompt(Some(&Recap { turns: 1, ..Default::default() }), &turns, true, "");
        assert!(forced.contains("Turn 1"), "full re-summarises everything");
        assert!(!forced.contains("The recap so far"));
    }

    #[test]
    fn a_long_session_shows_every_turn_briefly_with_its_tools() {
        let turns: Vec<Turn> = (1..=20)
            .map(|i| Turn { prompt: format!("question {i} {}", "q".repeat(3_000)), answer: "a".repeat(3_000), tools: vec!["Edit".into(), "Bash".into()] })
            .collect();
        let prompt = build_prompt(None, &turns, true, "");
        assert!(prompt.chars().count() < 48_000, "{} chars", prompt.chars().count());
        assert!(prompt.contains("Turn 1 (used Edit, Bash)\nUSER: question 1 "), "the oldest turn is still there");
        assert!(prompt.contains("Turn 20 (used Edit, Bash)"));
    }

    #[test]
    fn a_very_long_session_still_shows_its_first_turn() {
        let turns: Vec<Turn> = (1..=300)
            .map(|i| Turn { prompt: format!("question {i} {}", "q".repeat(2_000)), answer: "a".repeat(5_000), tools: vec![] })
            .collect();
        let prompt = build_prompt(None, &turns, true, "");
        assert!(prompt.chars().count() < 48_000, "{} chars", prompt.chars().count());
        assert!(prompt.contains("Turn 1\nUSER: question 1 "), "the oldest turn is still there");
        assert!(prompt.contains("Turn 300\n"));
    }

    #[test]
    fn a_brief_sees_every_turn_the_topics_and_latest_fuller() {
        let topic = Topic { title: "auth bug".into(), status: TopicStatus::Open, from_turn: 2, to_turn: 3 };
        let recap = Recap { topics: vec![topic.clone()], ..Default::default() };
        let turns: Vec<Turn> = (1..=10)
            .map(|i| Turn { prompt: format!("q{i} {}", "q".repeat(3000)), answer: format!("a{i} {}", "a".repeat(8000)), tools: vec![] })
            .collect();
        let prompt = brief_prompt(&recap, &topic, &turns, "");
        assert!(prompt.chars().count() < 40_000, "{} chars", prompt.chars().count());
        assert!(prompt.contains("auth bug") && prompt.contains("turns 2-3"));
        assert!(prompt.contains("\"topics\""), "the recap goes in as JSON");
        let shown = |i: usize| prompt.split(&format!("Turn {i}")).nth(1).map(|t| t.split("\nTurn ").next().unwrap().chars().count()).unwrap_or(0);
        for i in 1..=10 {
            assert!(shown(i) > 0, "turn {i} is there");
        }
        assert!(prompt.contains("Turn 2 [topic]\nUSER: q2") && prompt.contains("Turn 10 [latest]\nUSER: q10"));
        assert!(prompt.contains("Turn 4 [right after]\nUSER: q4"));
        assert!(prompt.contains("Turn 7\nUSER: q7"), "an unmarked turn is still shown");
        assert!(shown(2) > 2 * shown(7), "the topic's turns get more room: {} vs {}", shown(2), shown(7));
    }

    #[test]
    fn a_brief_clamps_a_range_past_the_end() {
        let topic = Topic { title: "t".into(), status: TopicStatus::Open, from_turn: 2, to_turn: 99 };
        let turns: Vec<Turn> = (1..=3).map(|i| Turn { prompt: format!("q{i}"), answer: "a".into(), tools: vec![] }).collect();
        let prompt = brief_prompt(&Recap::default(), &topic, &turns, "");
        assert!(prompt.contains("Turn 2 [topic]") && prompt.contains("Turn 3 [topic]") && !prompt.contains("Turn 4"));
    }

    #[test]
    fn brief_prompt_follows_the_language_rule() {
        let recap = Recap::default();
        let topic = Topic { title: "t".into(), status: TopicStatus::Open, from_turn: 1, to_turn: 1 };
        let turns = vec![Turn { prompt: "q".into(), answer: "a".into(), tools: vec![] }];
        assert!(brief_prompt(&recap, &topic, &turns, "").contains("language of the USER lines"));
        let ru = vec![Turn { prompt: "давай вынесем провайдеров".into(), answer: "a".into(), tools: vec![] }];
        assert!(brief_prompt(&recap, &topic, &ru, "").contains("this line the user wrote: \"давай вынесем провайдеров\""));
        assert!(brief_prompt(&recap, &topic, &turns, "English").contains("in English: a handover"));
    }

    #[test]
    fn an_answer_cut_off_in_its_topics_keeps_what_came_whole() {
        let raw = r#"{"now": "Бот обновлён", "done": ["a"], "how": "h", "yours": "",
          "topics": [{"title": "Переходы", "status": "open", "fromTurn": 1, "toTurn": 53},
                     {"title": "Формы", "status": "done", "fromTurn": 2, "to"#;
        let recap = parse_recap(raw, 53, "Basalt", "").expect("the whole fields survive");
        assert_eq!(recap.now, "Бот обновлён");
        assert_eq!(recap.topics.len(), 1);
        assert_eq!(recap.topics[0].title, "Переходы");
        assert!(parse_recap("no json here", 1, "m", "").is_none());
    }

    #[test]
    fn a_long_now_is_cut_at_a_word() {
        assert_eq!(shorten("short", 80), "short");
        let cut = shorten("Implementing Session Recap feature (stage 1-2): backend recap model in Rust + Settings", 80);
        assert!(cut.ends_with('…') && !cut.contains("Setti") && cut.chars().count() <= 80, "{cut}");
    }

    #[test]
    fn a_picked_language_replaces_the_users_own() {
        let turns = vec![Turn { prompt: "привет".into(), answer: "hi".into(), tools: vec![] }];
        assert!(build_prompt(None, &turns, false, "").contains("language of the USER lines"), "no line long enough to show");
        let ru = vec![Turn { prompt: "почини, пожалуйста, хук остановки".into(), answer: "done".into(), tools: vec![] }];
        assert!(build_prompt(None, &ru, false, "").contains("the same language as this line the user wrote: \"почини, пожалуйста, хук остановки\""));
        let fixed = build_prompt(None, &turns, false, "English");
        assert!(fixed.contains("every topic title) in English.") && !fixed.contains("USER lines below ("));
    }

    #[test]
    fn only_typed_prompts_are_turns() {
        let t = [
            r#"{"type":"user","message":{"content":"fix the hook"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}"#,
            r#"{"type":"user","message":{"content":"<task-notification>\n<task-id>x</task-id>"}}"#,
            r#"{"type":"user","isCompactSummary":true,"message":{"content":"This session is being continued..."}}"#,
            r#"{"type":"user","message":{"content":[{"type":"text","text":"[Request interrupted by user]"}]}}"#,
            r#"{"type":"user","message":{"content":"<command-name>/clear</command-name>"}}"#,
            r#"{"type":"user","message":{"content":"<local-command-stdout></local-command-stdout>"}}"#,
            r#"{"type":"user","message":{"content":"now the docs"}}"#,
        ]
        .join("\n");
        let got: Vec<String> = turns(&t).into_iter().map(|t| t.prompt).collect();
        assert_eq!(got, ["fix the hook", "now the docs"]);
        assert_eq!(scan(&t).0, 2, "the strip's count agrees");
    }

    #[test]
    fn a_session_id_is_never_a_path() {
        assert!(valid_session_id("314d1b84-9ddf-486f-9386-868c8b456ae8"));
        assert!(!valid_session_id("../settings"));
        assert!(!valid_session_id("a/b"));
        assert!(!valid_session_id(""));
    }

    #[test]
    fn parse_recap_tolerates_fences_and_junk() {
        let raw = "Here you go:\n```json\n{\"now\":\"working\",\"done\":[\"a\",\"b\",\"c\",\"d\"],\"how\":\"it works\",\"yours\":\"approval\",\"topics\":[{\"title\":\"bug\",\"status\":\"done\",\"fromTurn\":1,\"toTurn\":2},{\"status\":\"weird\"}]}\n```\nenjoy!";
        let got = parse_recap(raw, 4, "m1", "2026-12-14").expect("parsed");
        assert_eq!(got.now, "working");
        assert_eq!(got.done, vec!["a".to_string(), "b".into(), "c".into()]);
        assert_eq!(got.topics.len(), 1);
        assert_eq!(got.topics[0].status, TopicStatus::Done);
        assert_eq!(got.turns, 4);
        assert_eq!(got.model, "m1");
        assert_eq!(got.at, "2026-12-14");
        assert!(parse_recap("no braces at all", 0, "", "").is_none());
        let long = parse_recap(&format!("{{\"now\":\"{}\"}}", "n".repeat(100)), 0, "", "").unwrap();
        assert_eq!(long.now.chars().count(), 80);
    }

    #[test]
    fn transcript_paths_follow_both_agents() {
        let cwd = r"D:\Development\prog\tmp";
        assert_eq!(
            transcript_path("claude", cwd, "s1", Path::new("/claude"), Path::new("/qwen")),
            Path::new("/claude").join("D--Development-prog-tmp").join("s1.jsonl")
        );
        assert_eq!(
            transcript_path("qwen", cwd, "s1", Path::new("/claude"), Path::new("/qwen")),
            Path::new("/qwen").join("d--development-prog-tmp").join("chats").join("s1.jsonl")
        );
    }

    #[test]
    fn a_saved_recap_comes_back() {
        let dir = tempfile::tempdir().unwrap();
        let recap = Recap {
            now: "finishing up".into(),
            done: vec!["tests pass".into()],
            how: "It works.".into(),
            yours: String::new(),
            topics: vec![Topic { title: "bug".into(), status: TopicStatus::Open, from_turn: 1, to_turn: 2 }],
            turns: 2,
            model: "small".into(),
            at: "2026-12-14T00:00:00Z".into(),
        };
        let recaps = dir.path().join("recaps");
        save(&recaps, "s1", &recap).unwrap();
        assert_eq!(load(&recaps, "s1").as_ref(), Some(&recap));
        assert_eq!(load(&recaps, "nope"), None);
    }
}