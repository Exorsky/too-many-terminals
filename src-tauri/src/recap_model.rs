//! Runs a recap prompt on the model the user picked in Settings › Recap:
//! Claude Haiku through `claude -p` (as auto-naming does), or one of their own
//! models from `~/.qwen/settings.json`, asked directly on its OpenAI-compatible
//! `/chat/completions`. Plain Rust, no Tauri types. See docs/features/recap.md.

use std::time::Duration;

use serde_json::{json, Value};

/// What Settings stores for Haiku; anything else is a model id from the
/// user's Qwen settings.
pub const HAIKU: &str = "haiku";
const HAIKU_MODEL: &str = "claude-haiku-4-5-20251001";
/// A whole-session Reanalyze on a local model reads up to ~6K tokens and
/// writes a few hundred; a slow server can take a minute or two.
const TIMEOUT: Duration = Duration::from_secs(180);

/// The model's raw answer and the label to store with the recap.
pub async fn complete(model: &str, prompt: String) -> Result<(String, String), String> {
    if model == HAIKU {
        let reply = tokio::task::spawn_blocking(move || crate::namer::run_claude_print(&prompt, HAIKU_MODEL, TIMEOUT))
            .await
            .map_err(|e| e.to_string())?
            .ok_or("Haiku didn't answer (is `claude` on PATH and signed in?)")?;
        return Ok((reply, "Haiku".to_string()));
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
        "max_tokens": 1200,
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

