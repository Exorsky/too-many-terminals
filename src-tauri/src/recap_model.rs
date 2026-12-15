//! Runs a recap prompt on the model the user picked in Settings › Recap:
//! Claude Sonnet or Haiku through `claude -p` (as auto-naming does), or one of their own
//! models from `~/.qwen/settings.json`, asked directly on its OpenAI-compatible
//! `/chat/completions`. Plain Rust, no Tauri types. See docs/features/recap.md.

use std::time::Duration;

use serde_json::{json, Value};

/// The Claude models Settings offers: what it stores, the model id, the label
/// on the recap. Anything else is a model id from the user's Qwen settings.
const CLAUDE: [(&str, &str, &str); 2] = [
    ("sonnet", "claude-sonnet-5-5", "Sonnet 5.5"),
    ("haiku", "claude-haiku-5-5", "Haiku 5.5"),
];
/// A whole-session Reanalyze on a local model reads up to ~6K tokens and
/// writes a few hundred; a slow server can take a minute or two.
const TIMEOUT: Duration = Duration::from_secs(180);

/// The model's raw answer and the label to store with the recap.
pub async fn complete(model: &str, prompt: String) -> Result<(String, String), String> {
    if let Some(&(_, id, label)) = CLAUDE.iter().find(|(stored, ..)| *stored == model) {
        let reply = tokio::task::spawn_blocking(move || crate::namer::run_claude_print(&prompt, id, TIMEOUT))
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("{label} didn't answer (is `claude` on PATH and signed in?)"))?;
        return Ok((reply, label.to_string()));
    }
    let settings = crate::qwen::read_settings();
    let list = crate::qwen::parse(&settings);
    let entry = list.models.iter().find(|m| m.id == model).ok_or_else(|| format!("no model {model} in ~/.qwen/settings.json"))?;
    let key = crate::qwen::api_key(&settings, entry.env_key.as_deref());
    let reply = chat(&entry.base_url, key.as_deref(), model, &prompt).await?;
    Ok((reply, entry.name.clone()))
}

/// The request body: one user message, low temperature, a bounded answer.
pub fn chat_body(model: &str, prompt: &str) -> Value {
    json!({
        "model": model,
        "messages": [{ "role": "user", "content": prompt }],
        "temperature": 0.2,
        "max_tokens": 3000,
        "stream": false,
    })
}

/// The answer's text: `choices[0].message.content`, as a string or as parts.
pub fn chat_answer(response: &Value) -> Option<String> {
    let content = response.pointer("/choices/0/message/content")?;
    let text = match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join(""),
        _ => return None,
    };
    (!text.trim().is_empty()).then_some(text)
}

async fn chat(base_url: &str, key: Option<&str>, model: &str, prompt: &str) -> Result<String, String> {
    let client = reqwest::Client::builder().timeout(TIMEOUT).build().map_err(|e| e.to_string())?;
    let mut request = client
        .post(format!("{}/chat/completions", base_url.trim_end_matches('/')))
        .header("content-type", "application/json")
        .body(chat_body(model, prompt).to_string());
    if let Some(key) = key {
        request = request.bearer_auth(key);
    }
    let response = request.send().await.map_err(|e| format!("{base_url}: {e}"))?;
    let status = response.status();
    let raw = response.text().await.map_err(|e| format!("{base_url}: {e}"))?;
    let body: Value = serde_json::from_str(&raw).map_err(|_| format!("{model}: {status}, not JSON"))?;
    if !status.is_success() {
        let why = body.pointer("/error/message").and_then(Value::as_str).unwrap_or("request failed");
        return Err(format!("{model}: {status} {why}"));
    }
    chat_answer(&body).ok_or_else(|| format!("{model} answered with no text"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_body_is_one_user_message() {
        let body = chat_body("m", "hi");
        assert_eq!(body["model"], "m");
        assert_eq!(body["messages"][0]["content"], "hi");
        assert_eq!(body["stream"], false);
    }

    #[test]
    fn reads_the_answer_as_a_string_or_as_parts() {
        let plain = json!({ "choices": [{ "message": { "content": "{\"now\":\"x\"}" } }] });
        assert_eq!(chat_answer(&plain).as_deref(), Some("{\"now\":\"x\"}"));
        let parts = json!({ "choices": [{ "message": { "content": [{ "type": "text", "text": "a" }, { "type": "text", "text": "b" }] } }] });
        assert_eq!(chat_answer(&parts).as_deref(), Some("ab"));
        assert_eq!(chat_answer(&json!({ "choices": [{ "message": { "content": "  " } }] })), None);
        assert_eq!(chat_answer(&json!({})), None);
    }
}


/// A dev tool, not a test: runs the recap on any transcript and prints what
/// it costs. `RECAP_TRANSCRIPT=<path.jsonl> [RECAP_MODEL=sonnet|haiku|<id>] [RECAP_SHORT=1] [RECAP_DRY=1]
/// cargo test --lib try_recap -- --ignored --nocapture`. See docs/features/recap.md.
#[cfg(test)]
mod try_it {
    #[tokio::test]
    #[ignore]
    async fn try_recap() {
        let path = std::env::var("RECAP_TRANSCRIPT").expect("RECAP_TRANSCRIPT=<path to a .jsonl>");
        let t = std::time::Instant::now();
        let text = std::fs::read_to_string(&path).unwrap();
        let (count, _) = crate::recap::scan(&text);
        let scan_ms = t.elapsed().as_millis();
        let turns = crate::recap::turns(&text);
        let explain = std::env::var("RECAP_SHORT").is_err();
        let prompt = crate::recap::build_prompt(None, &turns, true, "", explain);
        let shown = prompt.matches("\nTurn ").count();
        let first = prompt.split("\nTurn ").nth(1).and_then(|s| s.split(|c: char| !c.is_ascii_digit()).next()).unwrap_or("-").to_string();
        println!("{} MB, scan {scan_ms} ms, {count} turns; Reanalyze prompt {} chars, {shown} turns shown, from turn {first}",
            text.len() / 1_000_000, prompt.chars().count());
        if std::env::var("RECAP_DRY").is_ok() {
            return;
        }
        // RECAP_BRIEF=<topic> with RECAP_IN=<recap.json>: the brief a Fork
        // would start from, written to RECAP_BRIEF_OUT.
        if let Ok(topic) = std::env::var("RECAP_BRIEF") {
            let recap: crate::recap::Recap = serde_json::from_str(&std::fs::read_to_string(std::env::var("RECAP_IN").unwrap()).unwrap()).unwrap();
            let topic = &recap.topics[topic.parse::<usize>().unwrap()];
            let prompt = crate::recap::brief_prompt(&recap, topic, &turns, "");
            let model = std::env::var("RECAP_MODEL").unwrap_or_else(|_| "sonnet".to_string());
            let t = std::time::Instant::now();
            let (brief, label) = super::complete(&model, prompt.clone()).await.unwrap();
            println!("brief prompt {} chars; {label} in {:?}; brief {} chars", prompt.chars().count(), t.elapsed(), brief.chars().count());
            std::fs::write(std::env::var("RECAP_BRIEF_OUT").unwrap(), brief.trim()).unwrap();
            return;
        }
        let model = std::env::var("RECAP_MODEL").unwrap_or_else(|_| "sonnet".to_string());
        let t = std::time::Instant::now();
        let (raw, label) = super::complete(&model, prompt).await.unwrap();
        let recap = crate::recap::parse_recap(&raw, turns.len(), &label, "", explain);
        if recap.is_none() {
            println!("--- raw answer, {} chars ---\n{raw}", raw.chars().count());
        }
        println!("{label} in {:?}\n{}", t.elapsed(), serde_json::to_string_pretty(&recap).unwrap());
        if let (Ok(out), Some(recap)) = (std::env::var("RECAP_OUT"), recap.as_ref()) {
            std::fs::write(out, serde_json::to_string_pretty(recap).unwrap()).unwrap();
        }
    }
}
