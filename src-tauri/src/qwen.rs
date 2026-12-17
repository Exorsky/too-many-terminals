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

/// A model's API key: the one put in Settings › Providers (the OS's
/// credential store), else its `envKey` variable from the environment, else
/// from the settings file's own `env` block (where Qwen Code reads it too).
pub fn api_key(settings: &Value, env_key: Option<&str>) -> Option<String> {
    key_with_source(settings, env_key?).map(|(key, _)| key)
}

/// The key and where it was found: "keychain", "environment" or "file".
pub fn key_with_source(settings: &Value, env_key: &str) -> Option<(String, &'static str)> {
    if let Some(key) = crate::providers::key_get(env_key) {
        return Some((key, "keychain"));
    }
    if let Some(key) = std::env::var(env_key).ok().filter(|k| !k.is_empty()) {
        return Some((key, "environment"));
    }
    let key = settings.pointer(&format!("/env/{env_key}"))?.as_str().filter(|k| !k.is_empty())?;
    Some((key.to_string(), "file"))
}

fn settings_path() -> Result<std::path::PathBuf, String> {
    Ok(dirs::home_dir().ok_or("no home directory")?.join(".qwen").join("settings.json"))
}

/// Puts a model in the user's list (`modelProviders.openai[]`), or renames
/// the one with that id. The file is theirs: one that doesn't parse is left
/// alone, and key order is kept. The key itself is never written here.
pub fn add_model(path: &std::path::Path, id: &str, name: &str, base_url: &str, env_key: &str) -> Result<(), String> {
    let mut settings = read_or_empty(path)?;
    let entry = serde_json::json!({ "id": id, "name": name, "baseUrl": base_url, "envKey": env_key });
    let list = list_mut(&mut settings)?;
    match list.iter_mut().find(|m| m.get("id").and_then(Value::as_str) == Some(id)) {
        Some(existing) => existing["name"] = serde_json::json!(name),
        None => list.push(entry),
    }
    write(path, &settings)
}

pub fn remove_model(path: &std::path::Path, id: &str) -> Result<(), String> {
    let mut settings = read_or_empty(path)?;
    // Its routed copies go with it.
    list_mut(&mut settings)?.retain(|m| m.get("id").and_then(Value::as_str).map_or(true, |m| base_id(m) != id));
    write(path, &settings)
}

/// OpenRouter's routing shortcuts: a model id ending in `:floor` goes to its
/// cheapest provider, `:nitro` to its fastest. Qwen Code sends nothing but
/// the id, so a session routed that way runs on a copy of the model's entry
/// under that id, kept out of the app's own lists.
const ROUTED: [(&str, &str); 2] = [("cheapest", ":floor"), ("fastest", ":nitro")];

fn base_id(id: &str) -> &str {
    ROUTED.iter().find_map(|(_, s)| id.strip_suffix(s)).unwrap_or(id)
}

/// The id to start a Qwen session on `id` with, under `routing` (Settings ›
/// Providers): the id itself, or its routed copy's, added to the file if
/// it isn't there yet. Only an OpenRouter model is routed.
pub fn routed_model(path: &std::path::Path, id: &str, routing: &str) -> Result<String, String> {
    let Some(&(_, suffix)) = ROUTED.iter().find(|(r, _)| *r == routing) else { return Ok(id.to_string()) };
    let mut settings = read_or_empty(path)?;
    let list = list_mut(&mut settings)?;
    let Some(entry) = list.iter().find(|m| m.get("id").and_then(Value::as_str) == Some(id)).cloned() else { return Ok(id.to_string()) };
    if !entry.get("baseUrl").and_then(Value::as_str).is_some_and(|u| u.contains("openrouter.ai")) {
        return Ok(id.to_string());
    }
    let routed = format!("{id}{suffix}");
    if !list.iter().any(|m| m.get("id").and_then(Value::as_str) == Some(routed.as_str())) {
        let mut copy = entry;
        let name = copy.get("name").and_then(Value::as_str).unwrap_or(id).to_string();
        copy["id"] = serde_json::json!(routed);
        copy["name"] = serde_json::json!(format!("{name} ({routing})"));
        list.push(copy);
        write(path, &settings)?;
    }
    Ok(routed)
}

pub fn routed_user_model(id: &str, routing: &str) -> Result<String, String> {
    routed_model(&settings_path()?, id, routing)
}

pub fn add_user_model(id: &str, name: &str, base_url: &str, env_key: &str) -> Result<(), String> {
    add_model(&settings_path()?, id, name, base_url, env_key)
}

pub fn remove_user_model(id: &str) -> Result<(), String> {
    remove_model(&settings_path()?, id)
}

fn read_or_empty(path: &std::path::Path) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw).map_err(|e| format!("{} doesn't parse, so it was left alone: {e}", path.display())),
        Err(_) => Ok(serde_json::json!({})),
    }
}

fn list_mut(settings: &mut Value) -> Result<&mut Vec<Value>, String> {
    let root = settings.as_object_mut().ok_or("the Qwen settings aren't an object")?;
    let providers = root.entry("modelProviders").or_insert_with(|| serde_json::json!({}));
    let list = providers.as_object_mut().ok_or("modelProviders isn't an object")?.entry("openai").or_insert_with(|| serde_json::json!([]));
    list.as_array_mut().ok_or_else(|| "modelProviders.openai isn't a list".to_string())
}

fn write(path: &std::path::Path, settings: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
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
            if base_id(&id) != id {
                return None; // a routed copy: see routed_model
            }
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
    fn a_routed_session_runs_on_a_hidden_copy_of_the_model() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        add_model(&path, "deepseek/v4", "DeepSeek V4", "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY").unwrap();
        add_model(&path, "local", "Local", "http://127.0.0.1:8081/v1", "BASALT_API_KEY").unwrap();
        assert_eq!(routed_model(&path, "deepseek/v4", "balanced").unwrap(), "deepseek/v4");
        assert_eq!(routed_model(&path, "local", "cheapest").unwrap(), "local", "only OpenRouter routes");
        assert_eq!(routed_model(&path, "deepseek/v4", "cheapest").unwrap(), "deepseek/v4:floor");
        assert_eq!(routed_model(&path, "deepseek/v4", "cheapest").unwrap(), "deepseek/v4:floor", "added once");
        let raw: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let list = raw["modelProviders"]["openai"].as_array().unwrap();
        assert_eq!(list.len(), 3);
        assert_eq!(list[2]["envKey"], "OPENROUTER_API_KEY");
        assert_eq!(list[2]["name"], "DeepSeek V4 (cheapest)");
        let ids: Vec<String> = parse(&raw).models.into_iter().map(|m| m.id).collect();
        assert_eq!(ids, ["deepseek/v4", "local"], "the copy stays out of the lists");
        routed_model(&path, "deepseek/v4", "fastest").unwrap();
        remove_model(&path, "deepseek/v4").unwrap();
        let raw: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(raw["modelProviders"]["openai"].as_array().unwrap().len(), 1, "its copies go with it");
    }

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
    fn adds_and_removes_a_model_keeping_the_rest_of_the_file() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join(".qwen").join("settings.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, r#"{"zeta":1,"model":{"name":"x"},"modelProviders":{"openai":[{"id":"local","baseUrl":"http://127.0.0.1:8081/v1"}]}}"#).unwrap();
        add_model(&path, "deepseek/v4", "DeepSeek", "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY").unwrap();
        add_model(&path, "deepseek/v4", "DeepSeek V4", "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY").unwrap();
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(raw.find("zeta").unwrap() < raw.find("modelProviders").unwrap(), "key order kept");
        assert!(!raw.contains("sk-"), "no key in the file");
        let list = parse(&serde_json::from_str(&raw).unwrap());
        assert_eq!(list.models.len(), 2);
        assert_eq!(list.models[1].name, "DeepSeek V4");
        remove_model(&path, "deepseek/v4").unwrap();
        assert_eq!(parse(&serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap()).models.len(), 1);
        std::fs::write(&path, "not json").unwrap();
        assert!(add_model(&path, "a", "a", "b", "C").unwrap_err().contains("left alone"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "not json");
    }

    #[test]
    fn no_providers_is_an_empty_list_not_an_error() {
        assert_eq!(parse(&json!({})), QwenModels::default());
    }
}

/// What a local server is doing, for the usage panel: llama.cpp-style
/// `/health` and `/slots` (Basalt and Strata both answer them). Anything a
/// server doesn't say stays empty rather than guessed.
#[derive(serde::Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServer {
    /// What it calls itself (`service`), else its address.
    pub name: String,
    pub base_url: String,
    pub up: bool,
    pub model: Option<String>,
    pub max_context: Option<u64>,
    pub busy: bool,
    /// The busiest slot's context and speed.
    pub ctx_used: Option<u64>,
    pub tok_s: Option<f64>,
    pub images: bool,
}

/// The root a server's `/health` lives at: its base URL without `/v1`.
pub fn server_root(base_url: &str) -> String {
    base_url.trim_end_matches('/').trim_end_matches("/v1").to_string()
}

pub fn read_server(base_url: &str, health: Option<&Value>, slots: Option<&Value>) -> LocalServer {
    let root = server_root(base_url);
    let host = root.trim_start_matches("http://").trim_start_matches("https://").to_string();
    let mut s = LocalServer { name: host, base_url: base_url.to_string(), ..Default::default() };
    let Some(h) = health else { return s };
    s.up = h.get("status").and_then(Value::as_str) == Some("ok") || h.get("loaded").and_then(Value::as_bool) == Some(true);
    if let Some(name) = h.get("service").and_then(Value::as_str) {
        let mut c = name.chars();
        s.name = c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default();
    }
    s.model = h.get("model").and_then(Value::as_str).map(str::to_string);
    s.max_context = h.get("max_context").and_then(Value::as_u64);
    s.images = h.get("images").and_then(Value::as_bool).unwrap_or(false);
    let slots = slots.and_then(Value::as_array).cloned().unwrap_or_default();
    let busiest = slots.iter().max_by_key(|sl| (sl.get("is_processing").and_then(Value::as_bool).unwrap_or(false), sl.get("ctx_used").and_then(Value::as_u64).unwrap_or(0)));
    if let Some(sl) = busiest {
        s.busy = sl.get("is_processing").and_then(Value::as_bool).unwrap_or(false);
        s.ctx_used = sl.get("ctx_used").and_then(Value::as_u64);
        s.tok_s = sl.get("tok_s").and_then(Value::as_f64).filter(|t| *t > 0.0);
        s.max_context = s.max_context.or_else(|| sl.get("n_ctx").and_then(Value::as_u64));
    }
    s
}

/// Every local server in the user's list (OpenRouter and other remote APIs
/// left out), each asked once.
pub async fn local_servers() -> Vec<LocalServer> {
    let models = parse(&read_settings()).models;
    let mut roots: Vec<String> = models.iter().map(|m| m.base_url.clone()).filter(|u| is_local(u)).collect();
    roots.sort();
    roots.dedup_by(|a, b| server_root(a) == server_root(b));
    let Ok(client) = reqwest::Client::builder().timeout(std::time::Duration::from_secs(2)).build() else { return Vec::new() };
    let get = |url: String| {
        let client = client.clone();
        async move { serde_json::from_str::<Value>(&client.get(url).send().await.ok()?.text().await.ok()?).ok() }
    };
    let mut out = Vec::new();
    for base in roots {
        let root = server_root(&base);
        let (health, slots) = tokio::join!(get(format!("{root}/health")), get(format!("{root}/slots")));
        out.push(read_server(&base, health.as_ref(), slots.as_ref()));
    }
    out
}

pub fn is_local(base_url: &str) -> bool {
    let host = base_url.split("://").nth(1).unwrap_or(base_url);
    ["127.", "localhost", "0.0.0.0", "[::1]", "192.168.", "10."].iter().any(|p| host.starts_with(p))
}

#[cfg(test)]
mod server_tests {
    use super::*;

    #[test]
    fn reads_what_a_server_says_and_nothing_more() {
        let h = serde_json::json!({"status":"ok","max_context":131072,"model":"Qwen4-35B-A3B","images":true,"loaded":true,"service":"basalt"});
        let sl = serde_json::json!([{"id":0,"n_ctx":131072,"is_processing":true,"ctx_used":48000,"tok_s":96.2},{"id":1,"is_processing":false,"ctx_used":90000}]);
        let s = read_server("http://127.0.0.1:8081/v1", Some(&h), Some(&sl));
        assert_eq!((s.name.as_str(), s.up, s.busy, s.ctx_used, s.max_context), ("Basalt", true, true, Some(48000), Some(131072)));
        assert_eq!(s.tok_s, Some(96.2));
        let down = read_server("http://127.0.0.1:8080/v1", None, None);
        assert_eq!((down.name.as_str(), down.up), ("127.0.0.1:8080", false));
        assert!(is_local("http://127.0.0.1:8081/v1") && !is_local("https://openrouter.ai/api/v1"));
    }
}
