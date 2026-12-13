//! The servers a Qwen Code session can run on, as the user already listed
//! them in `~/.qwen/settings.json` (`modelProviders.openai[]`). The app keeps
//! no list of its own: it reads theirs, asks each server whether it's up, and
//! starts `qwen --model <id>` on the one picked — Qwen resolves the address
//! and key from the same file. See docs/features/qwen.md.

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QwenModel {
    /// What `--model` takes.
    pub id: String,
    /// The user's own label for it ("Qwen4 35B-A3B NVFP4 (Basalt)").
    pub name: String,
    pub base_url: String,
    /// Whether the server answered just now. Filled in by [`check`].
    pub up: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct QwenModels {
    pub models: Vec<QwenModel>,
    /// `model.name` — what a bare `qwen` would start on.
    pub default_id: Option<String>,
}

/// The servers listed in a Qwen settings file. Entries without an id or a
/// base URL can't be started or checked, so they're skipped.
pub fn parse(settings: &Value) -> QwenModels {
    let models = settings
        .pointer("/modelProviders/openai")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let id = entry.get("id")?.as_str()?.to_string();
            let base_url = entry.get("baseUrl")?.as_str()?.trim_end_matches('/').to_string();
            let name = entry.get("name").and_then(Value::as_str).unwrap_or(&id).to_string();
            Some(QwenModel { id, name, base_url, up: false })
        })
        .collect();
    let default_id = settings.pointer("/model/name").and_then(Value::as_str).map(str::to_string);
    QwenModels { models, default_id }
}

/// How long a server gets to answer. A local server that's up answers in
/// milliseconds; this only bounds the wait on one that's down.
const CHECK_TIMEOUT: Duration = Duration::from_secs(2);

/// Asks every server for `GET <baseUrl>/models` — the one route every
/// OpenAI-compatible server has, so no per-server health endpoint is needed —
/// all at once, and marks the ones that answered 2xx.
pub async fn check(mut list: QwenModels) -> QwenModels {
    let Ok(client) = reqwest::Client::builder().timeout(CHECK_TIMEOUT).build() else {
        return list;
    };
    let probes = list.models.iter().map(|m| {
        let request = client.get(format!("{}/models", m.base_url)).send();
        async move { request.await.is_ok_and(|r| r.status().is_success()) }
    });
    let answers = join_all(probes).await;
    for (model, up) in list.models.iter_mut().zip(answers) {
        model.up = up;
    }
    list
}

/// `join_all` without pulling in the `futures` crate: each probe is spawned
/// on the tokio runtime the app already runs, then awaited in order.
async fn join_all<F>(futures: impl Iterator<Item = F>) -> Vec<bool>
where
    F: std::future::Future<Output = bool> + Send + 'static,
{
    let handles: Vec<_> = futures.map(tokio::spawn).collect();
    let mut out = Vec::with_capacity(handles.len());
    for handle in handles {
        out.push(handle.await.unwrap_or(false));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_servers_the_user_listed() {
        let settings = json!({
            "model": { "name": "Qwen4-35B-A3B", "baseUrl": "http://127.0.0.1:8081/v1" },
            "modelProviders": { "openai": [
                { "id": "Qwen4-35B-A3B", "name": "Qwen4 (Basalt)", "baseUrl": "http://127.0.0.1:8081/v1", "envKey": "X" },
                { "id": "qwen4:35b-a3b", "baseUrl": "http://127.0.0.1:11434/v1/" },
                { "name": "no id, can't be started", "baseUrl": "http://x" },
            ] },
        });
        let list = parse(&settings);
        assert_eq!(list.default_id.as_deref(), Some("Qwen4-35B-A3B"));
        assert_eq!(list.models.len(), 2);
        assert_eq!(list.models[0].name, "Qwen4 (Basalt)");
        // A missing name falls back to the id; a trailing slash is dropped so
        // `/models` doesn't become `//models`.
        assert_eq!(list.models[1].name, "qwen4:35b-a3b");
        assert_eq!(list.models[1].base_url, "http://127.0.0.1:11434/v1");
        assert!(list.models.iter().all(|m| !m.up));
    }

    #[test]
    fn no_providers_is_an_empty_list_not_an_error() {
        assert_eq!(parse(&json!({})), QwenModels::default());
    }
}
