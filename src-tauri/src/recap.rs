//! The session recap: a small model turns a transcript into a short JSON
//! summary — what's happening, what's done, what waits on the user — kept
//! per session so a long run can be picked back up. Plain Rust, no Tauri
//! types; the commands layer wires this up.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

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
/// The latest turn is what the recap is about, so it's shown nearly whole:
/// cut to its first 600 chars, an answer was all plan and no outcome.
const LATEST_PROMPT_CAP: usize = 2000;
const LATEST_ANSWER_CAP: usize = 8000;
const LATEST_STEPS_CAP: usize = 2500;
/// What an older turn's steps may take, at most.
const STEPS_CAP: usize = 120;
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
/// answer text (not thoughts) and its steps, each at most once, in order —
/// the description a call carries ("Read the Jira ticket"), else the tool's
/// name.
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

/// Something the agent really ran or read, and where the person can see it
/// for themselves (a link, a file, a command); empty when the session doesn't
/// show one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Fact {
    pub fact: String,
    pub proof: String,
}

/// A choice open to the person, and what it does and doesn't do.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Choice {
    pub option: String,
    pub effect: String,
}

/// The recap itself. `explained`, `turns`, `model` and `at` are filled in from
/// the caller's knowledge, never from the model. A short recap has `done` and
/// `how`; an explained one the fields from `idea` to `options` instead.
/// Defaults, so a recap saved before a field existed still opens.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Recap {
    pub now: String,
    pub done: Vec<String>,
    pub how: String,
    pub yours: String,
    pub idea: String,
    pub steps: Vec<String>,
    pub why: String,
    pub checked: Vec<Fact>,
    pub unchecked: Vec<String>,
    pub options: Vec<Choice>,
    pub explained: bool,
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
                prompt: crate::cli::without_agent_note(&prompt_text(&record)).to_string(),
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
                            Some("tool_use") => push_tool(&mut turn.tools, step(item.get("name"), item.get("input"))),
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
                if let Some(call) = part.get("functionCall") {
                    push_tool(&mut turn.tools, step(call.get("name"), call.get("args")));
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
pub(crate) fn is_turn(record: &Value) -> bool {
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

/// A tool call in a few words: its own description, else the tool's name.
fn step<'a>(name: Option<&'a Value>, input: Option<&'a Value>) -> &'a str {
    let text = |v: Option<&'a Value>| v.and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty());
    text(input.and_then(|i| i.get("description"))).or(text(name)).unwrap_or_default()
}

/// ` (used Read the ticket, Edit)`, its list cut to `max` chars; nothing for
/// a turn with no steps.
fn used(tools: &[String], max: usize) -> String {
    if tools.is_empty() || max == 0 { String::new() } else { format!(" (used {})", clip(&tools.join(", "), max)) }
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

/// What a short recap is asked for: where the session stands.
fn short_ask(lang: &str) -> String {
    format!(
        "You keep a short recap of a coding session so it can be picked back up \
         later. Write every value (now, each done item, how, yours and every topic title) in {lang}. Reply with ONLY \
         a JSON object — no markdown fences, no text around it — with exactly these \
         keys:\n\
         \"now\": one line, at most 80 chars, where the session stands after the last thing the assistant said.\n\
         \"done\": at most 3 short items, what was achieved.\n\
         \"how\": at most 2 sentences, how the result works now.\n\
         \"yours\": a question or decision the assistant last asked the user for and \
         didn't get yet; \"\" if it isn't waiting on the user. Never the assistant's \
         own next step.\n",
    )
}

/// What an explained recap is asked for: enough to answer the agent knowingly
/// instead of just pressing Enter. Short on purpose — judged on real sessions,
/// a longer list of fields fully answered fewer of the questions people went
/// on to ask. The rule against added consequences is there because Haiku twice said
/// that opening a merge request would build the image (the merge does).
fn explain_ask(lang: &str) -> String {
    format!(
        "You explain a coding session to the person running it, so they can answer the agent knowingly instead of \
         just pressing Enter. They did not write this code and may be lost. Write every value (and every topic \
         title) in {lang}, in plain everyday words and short sentences. Explain the subject of the LATEST turn: the \
         thing being built, changed or investigated. Never narrate the session (\"research is under way\" is \
         useless). Use only what the turns say: never add a consequence, a cause or a guarantee they don't state. \
         Opening a change for review, merging it and releasing it are separate steps with separate effects: never \
         run them together. Reply with ONLY a JSON object — no markdown fences, no text around it — with exactly \
         these keys:\n\
         \"now\": one line, at most 80 chars: the outcome or state after the LAST thing the assistant said.\n\
         \"idea\": 1-2 sentences for someone who understood nothing: what this is about, whether anything is broken, \
         the bottom line.\n\
         \"yours\": the question or decision the assistant is waiting on the user for; \"\" if none.\n\
         \"options\": at most 3 of {{\"option\", \"effect\"}}: a yes to \"yours\" first, then only choices the \
         assistant itself offered — never one of your own. The effect: what happens if they take it and what it does \
         NOT do, or that the turns don't say. [] if there is nothing to choose.\n\
         \"steps\": 3-5 short steps, in order, of how the thing works: who calls what, with whose access, what comes \
         back. If the assistant has just done something (a rollback, a deploy, a deletion), how it was done.\n\
         \"why\": 1-2 sentences: why this way, and what that belief rests on.\n\
         \"checked\": at most 3 of {{\"fact\", \"proof\"}}: what was really run or read; proof is the link, file or \
         command where the user can see it, copied from the turns, or \"\".\n\
         \"unchecked\": at most 3 short items: what is inferred or was not tested. If something similar was tested \
         instead of the thing itself, say so first.\n",
    )
}

/// The instruction for a small model to (re)write the recap. With no
/// `previous` (or `full`), every turn is shown; otherwise the previous recap
/// goes in as JSON and only the turns after it, so the model updates instead
/// of redoing. The whole prompt stays under [`PROMPT_BUDGET`] chars (or
/// [`FULL_BUDGET`]): the latest turn is shown nearly whole, the ones before it
/// share what is left. An answer too long for its share keeps its END: agents
/// put the plan first and the outcome, and the question, last.
/// `language` is the one picked in Settings (`"Russian"`), or empty for the
/// language the user writes in; `explain` asks for an explained recap.
pub fn build_prompt(previous: Option<&Recap>, turns: &[Turn], full: bool, language: &str, explain: bool) -> String {
    // A recap of the other kind has nothing to build on: carried over, an
    // explained one would explain turns it was never shown.
    let previous = if full { None } else { previous.filter(|p| p.explained == explain) };
    let start = previous.map_or(0, |p| p.turns.min(turns.len()));

    let lang = language_rule(language, turns);
    let mut out = if explain { explain_ask(&lang) } else { short_ask(&lang) };
    out.push_str(
        "\"topics\": the separate questions or threads the user raised, at most 8 \
         (fold small side questions into the thread they belong to) — an array of \
         {\"title\": at most 40 chars, \"status\": \"open\"/\"done\", \"fromTurn\": \
         first turn it spans, \"toTurn\": last turn it spans}.\n",
    );

    match previous {
        Some(prev) => {
            out.push_str("\nThe recap so far, to update (JSON): ");
            out.push_str(&serde_json::to_string(prev).unwrap_or_default());
            out.push('\n');
        }
        None => out.push_str("\nSummarise the whole session.\n"),
    }

    out.push_str("\nTurns, numbered from 1 (a long answer is cut to its end):\n");

    let Some((latest, older)) = turns[start..].split_last() else { return out };
    let section = |number: usize, turn: &Turn, steps: usize, prompt: usize, answer: usize| {
        format!(
            "Turn {number}{}\nUSER: {}\nASSISTANT: {}\n",
            used(&turn.tools, steps), clip(&turn.prompt, prompt), clip_end(&turn.answer, answer),
        )
    };
    let last = section(turns.len(), latest, LATEST_STEPS_CAP, LATEST_PROMPT_CAP, LATEST_ANSWER_CAP);

    let whole_session = previous.is_none();
    let mut budget = (if whole_session { FULL_BUDGET } else { PROMPT_BUDGET })
        .saturating_sub(out.chars().count() + last.chars().count() + MARGIN);
    // Every older turn gets an even share, so a long session shows all its
    // turns, shorter, rather than its newest ones only: the old ones hold the
    // topics it drifted away from. The question gets 2/5 of a share — it names
    // the topic — its steps up to 1/5, the answer the rest.
    let share = if older.is_empty() { 0 } else { (budget / older.len()).saturating_sub(40) };
    let prompt_cap = PROMPT_CAP.min((share * 2 / 5).max(60));
    let steps_cap = STEPS_CAP.min(share / 5);
    let answer_cap = ANSWER_CAP.min(share.saturating_sub(prompt_cap + steps_cap));
    let mut sections: Vec<String> = Vec::new();
    for (idx, turn) in older.iter().enumerate().rev() {
        let text = section(start + idx + 1, turn, steps_cap, prompt_cap, answer_cap);
        let size = text.chars().count();
        // Out of room (hundreds of turns): the oldest are dropped whole.
        if size > budget {
            break;
        }
        budget -= size;
        sections.push(text);
    }
    sections.reverse();
    out.push_str(&sections.concat());
    out.push_str(&last);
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
        // Steps come out of the answer's room, so the budget holds.
        let tools = used(&turn.tools, STEPS_CAP.min(a / 5));
        let a = a.saturating_sub(tools.chars().count());
        sections.push(format!("Turn {}{mark}{tools}\nUSER: {}\nASSISTANT: {}\n", idx + 1, clip(&turn.prompt, q), clip_end(&turn.answer, a)));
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

/// The last `max_chars` of `text`, marked where it was cut.
fn clip_end(text: &str, max_chars: usize) -> String {
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_string();
    }
    if max_chars == 0 {
        return String::new();
    }
    std::iter::once('…').chain(text.chars().skip(count - max_chars + 1)).collect()
}

/// The non-empty strings of a JSON array, at most `max`.
fn strings(value: Option<&Value>, max: usize) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(str::trim).filter(|t| !t.is_empty()).map(str::to_string).take(max).collect())
        .unwrap_or_default()
}

/// `(a, b)` of each `{a, b}` in a JSON array, at most `max`. A model that
/// writes a bare string instead of the object means `a`.
fn pairs(value: Option<&Value>, a: &str, b: &str, max: usize) -> Vec<(String, String)> {
    let text = |v: Option<&Value>| v.and_then(Value::as_str).unwrap_or_default().trim().to_string();
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|i| if i.is_string() { (text(Some(i)), String::new()) } else { (text(i.get(a)), text(i.get(b))) })
                .filter(|(first, _)| !first.is_empty())
                .take(max)
                .collect()
        })
        .unwrap_or_default()
}

/// Reads a model's answer into a `Recap`. Tolerant: everything from the first
/// `{` to the last `}` is taken (fences and chat around it are ignored),
/// missing keys default, `now` is clamped to 80 chars and `done` to 3 items.
/// `turns`, `model`, `at` and `explain` (which recap was asked for) come from
/// the caller, never the model.
pub fn parse_recap(raw: &str, turns: usize, model: &str, at: &str, explain: bool) -> Option<Recap> {
    // The popover shows plain text: `users_get` would keep its backticks.
    let raw = &raw.replace('`', "");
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
        done: strings(value.get("done"), 3),
        how: value.get("how").and_then(Value::as_str).unwrap_or_default().to_string(),
        yours: value.get("yours").and_then(Value::as_str).unwrap_or_default().to_string(),
        idea: value.get("idea").and_then(Value::as_str).unwrap_or_default().to_string(),
        steps: strings(value.get("steps"), 5),
        why: value.get("why").and_then(Value::as_str).unwrap_or_default().to_string(),
        checked: pairs(value.get("checked"), "fact", "proof", 3).into_iter().map(|(fact, proof)| Fact { fact, proof }).collect(),
        unchecked: strings(value.get("unchecked"), 3),
        options: pairs(value.get("options"), "option", "effect", 3).into_iter().map(|(option, effect)| Choice { option, effect }).collect(),
        explained: explain,
        topics,
        turns,
        model: model.to_string(),
        at: at.to_string(),
    })
}

/// Where a session stands, for `tmt recap`: our stored recap, Claude Code's
/// own summary when that is newer, else the end of the last answer. Calls no
/// model, so `behind` says how many turns the text lacks. `full` gives the
/// whole recap instead of its two lines.
pub fn standing(recap: Option<Recap>, transcript: &str, full: bool) -> Value {
    let (turns, away) = scan(transcript);
    let own = recap.filter(|r| away.as_ref().is_none_or(|a| a.turn <= r.turns));
    if let Some(r) = own {
        let behind = turns.saturating_sub(r.turns);
        return if full {
            json!({ "from": "recap", "behind": behind, "recap": r })
        } else {
            json!({ "from": "recap", "behind": behind, "now": r.now, "waitsFor": r.yours })
        };
    }
    if let Some(a) = away {
        return json!({ "from": "claude", "behind": turns.saturating_sub(a.turn), "now": a.text });
    }
    match crate::cli::last_reply(transcript) {
        // The end: that's where an answer puts its outcome and its question.
        Some(text) => json!({ "from": "lastAnswer", "now": clip_end(&text, if full { 3000 } else { 400 }) }),
        None => json!({ "from": "none" }),
    }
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
    fn standing_takes_the_newest_account_there_is() {
        let prompt = r#"{"type":"user","message":{"content":"go"}}"#;
        let answer = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Done. Merge it?"}]}}"#;
        let away = r#"{"type":"system","subtype":"away_summary","content":"Claude's own","timestamp":"t"}"#;
        let recap = |turns| Some(Recap { now: "Ours".into(), yours: "a yes".into(), turns, ..Recap::default() });

        let two_turns = [prompt, answer, prompt, answer].join("\n");
        let ours = standing(recap(1), &two_turns, false);
        assert_eq!((ours["now"].as_str(), ours["waitsFor"].as_str(), ours["behind"].as_u64()), (Some("Ours"), Some("a yes"), Some(1)));
        assert_eq!(standing(recap(1), &two_turns, true)["recap"]["now"], "Ours");

        let with_away = format!("{two_turns}\n{away}");
        assert_eq!(standing(recap(1), &with_away, false)["now"], "Claude's own", "written after our recap");
        assert_eq!(standing(recap(2), &with_away, false)["now"], "Ours");

        assert_eq!(standing(None, &two_turns, false)["now"], "Done. Merge it?");
        assert_eq!(standing(None, "", false)["from"], "none");
    }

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
        let prompt = build_prompt(Some(&previous), &turns, false, "", false);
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
        assert!(build_prompt(None, &turns, false, "", false).contains("Turn 1"));
        let forced = build_prompt(Some(&Recap { turns: 1, ..Default::default() }), &turns, true, "", false);
        assert!(forced.contains("Turn 1"), "full re-summarises everything");
        assert!(!forced.contains("The recap so far"));
    }

    #[test]
    fn a_long_session_shows_every_turn_briefly_with_its_tools() {
        let turns: Vec<Turn> = (1..=20)
            .map(|i| Turn { prompt: format!("question {i} {}", "q".repeat(3_000)), answer: "a".repeat(3_000), tools: vec!["Edit".into(), "Bash".into()] })
            .collect();
        let prompt = build_prompt(None, &turns, true, "", false);
        assert!(prompt.chars().count() < 48_000, "{} chars", prompt.chars().count());
        assert!(prompt.contains("Turn 1 (used Edit, Bash)\nUSER: question 1 "), "the oldest turn is still there");
        assert!(prompt.contains("Turn 20 (used Edit, Bash)"));
    }

    #[test]
    fn a_very_long_session_still_shows_its_first_turn() {
        let turns: Vec<Turn> = (1..=300)
            .map(|i| Turn { prompt: format!("question {i} {}", "q".repeat(2_000)), answer: "a".repeat(5_000), tools: vec![] })
            .collect();
        let prompt = build_prompt(None, &turns, true, "", false);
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
        let recap = parse_recap(raw, 53, "Basalt", "", false).expect("the whole fields survive");
        assert_eq!(recap.now, "Бот обновлён");
        assert_eq!(recap.topics.len(), 1);
        assert_eq!(recap.topics[0].title, "Переходы");
        assert!(parse_recap("no json here", 1, "m", "", false).is_none());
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
        assert!(build_prompt(None, &turns, false, "", false).contains("language of the USER lines"), "no line long enough to show");
        let ru = vec![Turn { prompt: "почини, пожалуйста, хук остановки".into(), answer: "done".into(), tools: vec![] }];
        assert!(build_prompt(None, &ru, false, "", false).contains("the same language as this line the user wrote: \"почини, пожалуйста, хук остановки\""));
        let fixed = build_prompt(None, &turns, false, "English", false);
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
        let got = parse_recap(raw, 4, "m1", "2026-12-14", false).expect("parsed");
        assert_eq!(got.now, "working");
        assert_eq!(got.done, vec!["a".to_string(), "b".into(), "c".into()]);
        assert_eq!(got.topics.len(), 1);
        assert_eq!(got.topics[0].status, TopicStatus::Done);
        assert_eq!(got.turns, 4);
        assert_eq!(got.model, "m1");
        assert_eq!(got.at, "2026-12-14");
        assert!(parse_recap("no braces at all", 0, "", "", false).is_none());
        let long = parse_recap(&format!("{{\"now\":\"{}\"}}", "n".repeat(100)), 0, "", "", false).unwrap();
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
            ..Default::default()
        };
        let recaps = dir.path().join("recaps");
        save(&recaps, "s1", &recap).unwrap();
        assert_eq!(load(&recaps, "s1").as_ref(), Some(&recap));
        assert_eq!(load(&recaps, "nope"), None);
    }

    #[test]
    fn the_latest_turn_keeps_its_end_and_its_steps() {
        let answer = format!("First I'll read the ticket. {} Shall I open the MR?", "x".repeat(6_000));
        let turns = vec![
            Turn { prompt: "q1".into(), answer: format!("plan {} outcome one", "y".repeat(3_000)), tools: vec![] },
            Turn { prompt: "q2".into(), answer, tools: vec!["Read the Jira ticket".into()] },
        ];
        for explain in [false, true] {
            let prompt = build_prompt(None, &turns, true, "", explain);
            assert!(prompt.contains("First I'll read the ticket.") && prompt.contains("Shall I open the MR?"), "the latest answer is whole");
            assert!(prompt.contains("outcome one") && !prompt.contains("plan y"), "an older one keeps its end");
            assert!(prompt.contains("Turn 2 (used Read the Jira ticket)"));
        }
    }

    #[test]
    fn steps_are_descriptions_where_a_call_has_one() {
        let claude = [
            r#"{"type":"user","message":{"content":"go"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"ls","description":"List files"}},{"type":"tool_use","name":"Read","input":{"file_path":"a"}}]}}"#,
        ]
        .join("\n");
        assert_eq!(turns(&claude)[0].tools, ["List files", "Read"]);
        let qwen = [
            r#"{"type":"user","message":{"role":"user","parts":[{"text":"go"}]}}"#,
            r#"{"type":"assistant","message":{"role":"model","parts":[{"functionCall":{"name":"run_shell_command","args":{"description":"List files"}}}]}}"#,
        ]
        .join("\n");
        assert_eq!(turns(&qwen)[0].tools, ["List files"]);
    }

    #[test]
    fn many_steps_stay_within_the_budgets() {
        let turns: Vec<Turn> = (1..=60)
            .map(|i| Turn { prompt: format!("q{i}"), answer: "a".repeat(9_000), tools: (0..60).map(|n| format!("Read the file number {n} of turn {i}")).collect() })
            .collect();
        let prompt = build_prompt(None, &turns, true, "", true);
        assert!(prompt.chars().count() < 48_000, "{} chars", prompt.chars().count());
        assert!(prompt.contains("\nTurn 1 (used "), "the oldest turn is still there");
        let topic = Topic { title: "t".into(), status: TopicStatus::Open, from_turn: 1, to_turn: 2 };
        let brief = brief_prompt(&Recap::default(), &topic, &turns, "");
        assert!(brief.chars().count() < 40_000, "{} chars", brief.chars().count());
    }

    #[test]
    fn a_recap_of_the_other_kind_is_not_built_on() {
        let turns = turns(r#"{"type":"user","message":{"content":"why is it slow"}}"#);
        let short = Recap { turns: 1, now: "OLD".into(), ..Default::default() };
        let prompt = build_prompt(Some(&short), &turns, false, "", true);
        assert!(prompt.contains("why is it slow") && !prompt.contains("OLD"));
        let explained = Recap { explained: true, ..short };
        assert!(build_prompt(Some(&explained), &turns, false, "", true).contains("OLD"));
    }

    #[test]
    fn an_explained_recap_is_parsed_and_marked() {
        let raw = r#"{"now":"Waits for a yes","idea":"A read-only tool.","yours":"Open the MR?","options":[{"option":"Yes","effect":"Opens an MR, merges nothing"},{"effect":"no option"}],
          "steps":["The client calls it"," "],"why":"Same scope as `users_get`.","checked":[{"fact":"Scope works","proof":"https://x"},"Read the code"],"unchecked":["Never called live"],"topics":[]}"#;
        let got = parse_recap(raw, 1, "Sonnet", "", true).unwrap();
        assert!(got.explained);
        assert_eq!(got.options, [Choice { option: "Yes".into(), effect: "Opens an MR, merges nothing".into() }]);
        assert_eq!(got.steps, ["The client calls it"]);
        assert_eq!(got.why, "Same scope as users_get.", "plain text, no markdown");
        assert_eq!(got.checked[1], Fact { fact: "Read the code".into(), proof: String::new() });
        assert_eq!(got.unchecked, ["Never called live"]);
        assert!(!parse_recap(raw, 1, "Sonnet", "", false).unwrap().explained);
    }

    #[test]
    fn a_recap_saved_before_explain_still_opens() {
        let old = r#"{"now":"n","done":["d"],"how":"h","yours":"","topics":[],"turns":3,"model":"Haiku","at":"1"}"#;
        let recap: Recap = serde_json::from_str(old).unwrap();
        assert_eq!((recap.turns, recap.explained), (3, false));
    }
}
