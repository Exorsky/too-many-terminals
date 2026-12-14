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
    /// The variable holding its API key (`envKey`) — the name, never the
    /// value, and never sent to the frontend.
    #[serde(skip)]
    pub env_key: Option<String>,
}

/// The user's `~/.qwen/settings.json`, or `Null` when there is none.
pub fn read_settings() -> Value {
    dirs::home_dir()
        .and_then(|h| std::fs::read_to_string(h.join(".qwen").join("settings.json")).ok())
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or(Value::Null)
}

/// A model's API key: its `envKey` variable from the environment, else from
/// the settings file's own `env` block (where Qwen Code reads it too).
pub fn api_key(settings: &Value, env_key: Option<&str>) -> Option<String> {
    let key = env_key?;
    std::env::var(key).ok().or_else(|| settings.pointer(&format!("/env/{key}"))?.as_str().map(str::to_string))
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct QwenModels {
    pub models: Vec<QwenModel>,
    /// `model.name` — what a bare `qwen` would start on.
    pub default_id: Option<String>,
}

/// Defaults for a Qwen session an agent opened (`tmt start`), handed over as
/// `QWEN_CODE_SYSTEM_DEFAULTS_PATH`. Its memory subagents run after every
/// answer — minutes on a local server's one slot, and tool calls that make a
/// finished session look busy — and a worker has nothing to remember. As
/// system *defaults* they rank below the user's own settings, so their
/// `memory` still wins. Writes the file under `home/.tmt` and returns it.
pub fn worker_defaults(home: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
    let dir = home.join(".tmt");
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("qwen-worker-defaults.json");
    let body = serde_json::json!({ "memory": { "enableManagedAutoMemory": false, "enableManagedAutoDream": false } });
    std::fs::write(&path, serde_json::to_string_pretty(&body).unwrap())?;
    Ok(path)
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
            let env_key = entry.get("envKey").and_then(Value::as_str).map(str::to_string);
            Some(QwenModel { id, name, base_url, up: false, env_key })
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
    fn a_worker_runs_without_memory_subagents() {
        let tmp = tempfile::tempdir().unwrap();
        let path = worker_defaults(tmp.path()).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["memory"]["enableManagedAutoMemory"], false);
        assert_eq!(v["memory"]["enableManagedAutoDream"], false);
        assert_eq!(worker_defaults(tmp.path()).unwrap(), path, "rewritten in place");
    }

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
    fn a_key_comes_from_the_environment_or_the_settings_env_block() {
        let settings = json!({ "env": { "TMT_TEST_RECAP_KEY": "from-file" } });
        assert_eq!(api_key(&settings, Some("TMT_TEST_RECAP_KEY")).as_deref(), Some("from-file"));
        assert_eq!(api_key(&settings, None), None);
        assert_eq!(api_key(&settings, Some("TMT_TEST_NO_SUCH_KEY")), None);
        let list = parse(&json!({ "modelProviders": { "openai": [{ "id": "m", "baseUrl": "http://x", "envKey": "K" }] } }));
        assert_eq!(list.models[0].env_key.as_deref(), Some("K"));
    }

    #[test]
    fn no_providers_is_an_empty_list_not_an_error() {
        assert_eq!(parse(&json!({})), QwenModels::default());
    }
}
