//! Models from other providers, called on an agent's behalf: `tmt models`
//! and `tmt ask`. The models are the user's Qwen list (`qwen.rs`); what the
//! app adds is a key kept in the OS's own store, a price list, a log of every
//! call, a daily limit, and the files a call may read and write. Plain Rust:
//! `hook_server.rs` wires it to the pipe. See docs/features/providers.md.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The service name keys are stored under in the OS's store; the account is
/// the key's variable name (`OPENROUTER_API_KEY`), as Qwen Code names it.
const SERVICE: &str = "too-many-terminals";

/// A variable name, the only thing that may name a key: it is also put into a
/// session's environment.
pub fn valid_env_key(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

pub fn key_get(env_key: &str) -> Option<String> {
    keyring::Entry::new(SERVICE, env_key).ok()?.get_password().ok().filter(|k| !k.is_empty())
}

pub fn key_set(env_key: &str, key: &str) -> Result<(), String> {
    let key = key.trim();
    if !valid_env_key(env_key) {
        return Err(format!("{env_key} isn't a variable name"));
    }
    if key.is_empty() || key.chars().any(char::is_whitespace) {
        return Err("that doesn't look like a key".into());
    }
    keyring::Entry::new(SERVICE, env_key).and_then(|e| e.set_password(key)).map_err(|e| e.to_string())
}

pub fn key_delete(env_key: &str) -> Result<(), String> {
    match keyring::Entry::new(SERVICE, env_key).and_then(|e| e.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Enough of a key to tell two apart, never enough to use: `sk-or-…3cd`.
pub fn mask(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() < 12 {
        return "•••".into();
    }
    let head: String = chars[..6].iter().collect();
    let tail: String = chars[chars.len() - 3..].iter().collect();
    format!("{head}…{tail}")
}

/// One model in a provider's catalog, with prices in USD per token (per
/// image for `image`, per request for `request`). OpenRouter's `/models`
/// carries all of this; a server that doesn't gives zeros.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    pub context: u64,
    pub takes: Vec<String>,
    pub makes: Vec<String>,
    /// It can call tools, so it can run a session.
    pub tools: bool,
    pub prompt: f64,
    pub completion: f64,
    /// Per input image.
    pub image: f64,
    /// Per output image token: a 1024×1024 picture came to 1290 of them.
    pub image_output: f64,
    pub request: f64,
}

impl CatalogModel {
    pub fn makes_images(&self) -> bool {
        self.makes.iter().any(|m| m == "image")
    }
}

fn price(pricing: &Value, key: &str) -> f64 {
    pricing.get(key).and_then(Value::as_str).and_then(|s| s.parse().ok()).unwrap_or(0.0)
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect()
}

/// A `/models` answer as the catalog. Routers whose price is decided per
/// request (`openrouter/auto`, price -1) can't be priced ahead, so they're left out.
pub fn parse_catalog(v: &Value) -> Vec<CatalogModel> {
    v.get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let id = m.get("id")?.as_str()?.to_string();
            let pricing = m.get("pricing").cloned().unwrap_or(Value::Null);
            let (prompt, completion) = (price(&pricing, "prompt"), price(&pricing, "completion"));
            if prompt < 0.0 || completion < 0.0 {
                return None;
            }
            let arch = m.get("architecture");
            Some(CatalogModel {
                name: m.get("name").and_then(Value::as_str).unwrap_or(&id).to_string(),
                context: m.get("context_length").and_then(Value::as_u64).unwrap_or(0),
                takes: strings(arch.and_then(|a| a.get("input_modalities"))),
                makes: strings(arch.and_then(|a| a.get("output_modalities"))),
                tools: strings(m.get("supported_parameters")).iter().any(|p| p == "tools"),
                prompt,
                completion,
                image: price(&pricing, "image"),
                image_output: price(&pricing, "image_output"),
                request: price(&pricing, "request"),
                id,
            })
        })
        .collect()
}

/// One way to reach a model: OpenRouter's providers, each at its own price
/// and quantization. `tag` is what `provider.order` takes.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Endpoint {
    pub tag: String,
    pub provider: String,
    pub quantization: String,
    pub prompt: f64,
    pub completion: f64,
}

pub fn parse_endpoints(v: &Value) -> Vec<Endpoint> {
    v.pointer("/data/endpoints")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|e| {
            let pricing = e.get("pricing").cloned().unwrap_or(Value::Null);
            Some(Endpoint {
                tag: e.get("tag")?.as_str()?.to_string(),
                provider: e.get("provider_name").and_then(Value::as_str).unwrap_or_default().to_string(),
                quantization: e.get("quantization").and_then(Value::as_str).unwrap_or("unknown").to_string(),
                prompt: price(&pricing, "prompt"),
                completion: price(&pricing, "completion"),
            })
        })
        .collect()
}

/// The catalog changes a few times a day; an hour old is fresh enough, and
/// it's a megabyte or two to fetch.
const CATALOG_TTL: Duration = Duration::from_secs(3600);
static CATALOG: Mutex<Option<(Instant, String, Vec<CatalogModel>)>> = Mutex::new(None);

fn client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder().timeout(timeout).build().map_err(|e| e.to_string())
}

/// `GET <base>/models`, kept for an hour. Asks without a key: OpenRouter's
/// catalog is public.
pub async fn catalog(base_url: &str) -> Result<Vec<CatalogModel>, String> {
    if let Some((at, base, list)) = CATALOG.lock().unwrap().as_ref() {
        if base == base_url && at.elapsed() < CATALOG_TTL {
            return Ok(list.clone());
        }
    }
    let body = client(Duration::from_secs(20))?
        .get(format!("{base_url}/models"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let list = parse_catalog(&serde_json::from_str(&body).map_err(|e| e.to_string())?);
    *CATALOG.lock().unwrap() = Some((Instant::now(), base_url.to_string(), list.clone()));
    Ok(list)
}

pub async fn endpoints(base_url: &str, id: &str) -> Result<Vec<Endpoint>, String> {
    let body = client(Duration::from_secs(20))?
        .get(format!("{base_url}/models/{id}/endpoints"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    Ok(parse_endpoints(&serde_json::from_str(&body).map_err(|e| e.to_string())?))
}

async fn get_data(base_url: &str, path: &str, key: &str) -> Option<Value> {
    let body = client(Duration::from_secs(10)).ok()?.get(format!("{base_url}/{path}")).bearer_auth(key).send().await.ok()?.text().await.ok()?;
    serde_json::from_str::<Value>(&body).ok()?.get("data").cloned()
}

/// The account's credits from `GET /credits`: bought and spent, in USD.
/// None when the key may not see them (an organization's non-admin key gets
/// a 403, which has no `data`).
pub fn parse_credits(data: &Value) -> Option<Value> {
    let total = data.get("total_credits")?.as_f64()?;
    let used = data.get("total_usage")?.as_f64()?;
    Some(json!({ "total": total, "used": used, "left": total - used }))
}

/// What a key may still spend, as OpenRouter's `GET /key` tells it, and what
/// is left on the account (`GET /credits`), asked together.
pub async fn key_limits(base_url: &str, key: &str) -> Option<Value> {
    let (d, credits) = tokio::join!(get_data(base_url, "key", key), get_data(base_url, "credits", key));
    let d = d?;
    Some(json!({
        "limit": d.get("limit"), "remaining": d.get("limit_remaining"), "reset": d.get("limit_reset"),
        "usageToday": d.get("usage_daily"), "expiresAt": d.get("expires_at"),
        "credits": credits.as_ref().and_then(parse_credits),
    }))
}

/// One call, as the log keeps it. The prompt only by its start: the log is
/// for seeing what was spent on what, not a second copy of the work.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Call {
    /// Ties the end of a call to its start, for the sidebar's live row.
    pub id: String,
    /// Local time, RFC 3339.
    pub at: String,
    /// The tab that asked.
    pub session: String,
    pub model: String,
    pub name: String,
    pub provider: Option<String>,
    pub cost: f64,
    pub seconds: f64,
    pub prompt: String,
    pub files: Vec<String>,
    pub error: Option<String>,
}

const PROMPT_KEPT: usize = 80;

pub fn prompt_start(prompt: &str) -> String {
    let flat = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
    match flat.char_indices().nth(PROMPT_KEPT) {
        Some((i, _)) => format!("{}…", &flat[..i]),
        None => flat,
    }
}

pub fn ledger_path(home: &Path) -> PathBuf {
    home.join(".tmt").join("asks.jsonl")
}

pub fn append(path: &Path, call: &Call) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    writeln!(file, "{}", serde_json::to_string(call)?)
}

/// Every call logged, oldest first; a line that doesn't parse is skipped.
// ponytail: reads the whole log each time; rotate it by month if it ever grows past a few MB.
pub fn calls(path: &Path) -> Vec<Call> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}

fn local_date(at: &str) -> Option<chrono::NaiveDate> {
    Some(chrono::DateTime::parse_from_rfc3339(at).ok()?.with_timezone(&chrono::Local).date_naive())
}

/// What the calls logged on `day` (local) cost together.
pub fn spent_on(calls: &[Call], day: chrono::NaiveDate) -> f64 {
    calls.iter().filter(|c| local_date(&c.at) == Some(day)).map(|c| c.cost).sum()
}

pub fn today() -> chrono::NaiveDate {
    chrono::Local::now().date_naive()
}

/// Money set aside for calls under way, so two at once can't both pass a
/// limit that only one fits under.
static RESERVED: Mutex<f64> = Mutex::new(0.0);

/// Held while a call is under way; gives its money back when dropped. Drop it
/// after the call is logged, so the cost is always counted in one of the two.
#[derive(Debug)]
pub struct Reservation(f64);

impl Drop for Reservation {
    fn drop(&mut self) {
        *RESERVED.lock().unwrap() -= self.0;
    }
}

/// Sets `estimate` aside if what was spent today (read under the same lock,
/// so a call finishing meanwhile can't slip between), what is under way and
/// it fit under `limit`.
pub fn reserve(spent: impl FnOnce() -> f64, estimate: f64, limit: f64) -> Result<Reservation, String> {
    let mut reserved = RESERVED.lock().unwrap();
    let spent = spent();
    if limit <= 0.0 || spent + *reserved + estimate > limit {
        let under_way = if *reserved > 0.0 { format!(", ${:.2} in calls under way", *reserved) } else { String::new() };
        return Err(format!(
            "today's limit for agents is ${limit:.2}: ${spent:.2} spent{under_way}, and this call is about ${estimate:.2}. The person can raise it in Settings › Providers"
        ));
    }
    *reserved += estimate;
    Ok(Reservation(estimate))
}

/// Tokens a 1024×1024 picture came to (measured on gemini-2.5-flash-image).
const IMAGE_TOKENS: f64 = 1290.0;

/// What a call will likely cost: the price list with a 1000-token answer, or
/// the dearest of this model's last five calls if that's more. On the high
/// side on purpose: it's what the limit and `--max-usd` are checked against.
/// None when neither is known: such a call can't be held to a limit.
pub fn estimate(model: Option<&CatalogModel>, past: &[f64], prompt_chars: usize, images: usize) -> Option<f64> {
    let recent = past.iter().rev().take(5).copied().reduce(f64::max);
    let listed = model.map(|m| listed_price(m, prompt_chars, images));
    match (recent, listed) {
        (None, None) => None,
        (r, l) => Some(r.unwrap_or(0.0).max(l.unwrap_or(0.0))),
    }
}

fn listed_price(m: &CatalogModel, prompt_chars: usize, images: usize) -> f64 {
    let input = prompt_chars as f64 / 4.0 * m.prompt + images as f64 * (m.image + IMAGE_TOKENS * m.prompt);
    let output = if m.makes_images() { IMAGE_TOKENS * m.image_output + 200.0 * m.completion } else { 1000.0 * m.completion };
    input + output + m.request
}

/// The answer length `--max-usd` leaves room for, when it binds: past that
/// the provider stops the answer, so the cap holds for text. Not for images,
/// whose tokens a short limit would cut off.
pub fn max_tokens(model: &CatalogModel, max_usd: f64, prompt_chars: usize) -> Option<u64> {
    if model.makes_images() || model.completion <= 0.0 {
        return None;
    }
    let room = (max_usd - prompt_chars as f64 / 4.0 * model.prompt - model.request) / model.completion;
    (room < 16384.0).then(|| room.max(1.0) as u64)
}

/// The largest picture `--image` sends.
const MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;

fn canonical(path: &Path) -> Result<PathBuf, String> {
    std::fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))
}

/// A picture `--image` sends, read once when it's checked: what the person
/// allows is what goes out, even if the file changes while they decide.
#[derive(Debug)]
pub struct Image {
    pub path: PathBuf,
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}

/// A file `--image` may send: inside the session's folder once links are
/// followed, a picture, and not huge. Anything else on the disk (`~/.ssh`)
/// stays where it is, whoever asks.
pub fn input_file(root: &Path, path: &Path) -> Result<Image, String> {
    let root = canonical(root)?;
    let file = canonical(&root.join(path))?;
    if !file.starts_with(&root) {
        return Err(format!("{} is outside this session's folder; only files in it can be sent", path.display()));
    }
    let mime = mime_of(&file)?;
    let too_big = || format!("{} isn't a file of at most 10 MB", path.display());
    if !std::fs::metadata(&file).map_err(|e| e.to_string())?.is_file() {
        return Err(too_big());
    }
    let mut bytes = Vec::new();
    use std::io::Read;
    std::fs::File::open(&file).map_err(|e| e.to_string())?.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(too_big());
    }
    Ok(Image { path: file, mime, bytes })
}

/// Where `--out` may write: a new or plain file in a folder inside the
/// session's, never through a link.
pub fn output_file(root: &Path, path: &Path) -> Result<PathBuf, String> {
    let root = canonical(root)?;
    let full = root.join(path);
    let name = full.file_name().ok_or_else(|| format!("{} names no file", path.display()))?;
    let dir = canonical(full.parent().unwrap_or(&root))?;
    if !dir.starts_with(&root) {
        return Err(format!("{} is outside this session's folder; write inside it", path.display()));
    }
    let file = dir.join(name);
    if let Ok(meta) = std::fs::symlink_metadata(&file) {
        if !meta.is_file() {
            return Err(format!("{} is a link or a folder", path.display()));
        }
    }
    Ok(file)
}

fn mime_of(path: &Path) -> Result<&'static str, String> {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("png") => Ok("image/png"),
        Some("jpg" | "jpeg") => Ok("image/jpeg"),
        Some("webp") => Ok("image/webp"),
        Some("gif") => Ok("image/gif"),
        _ => Err(format!("{} isn't a png, jpg, webp or gif", path.display())),
    }
}

pub struct Request<'a> {
    pub model: &'a str,
    pub prompt: &'a str,
    pub images: &'a [Image],
    pub provider: Option<&'a str>,
    /// Settings › Providers › routing; used when no provider is pinned.
    pub routing: &'a str,
    pub makes_images: bool,
    pub max_tokens: Option<u64>,
}

/// OpenRouter's `provider.sort` for a routing setting; None leaves the choice
/// to OpenRouter.
pub fn sort_by(routing: &str) -> Option<&'static str> {
    match routing {
        "cheapest" => Some("price"),
        "fastest" => Some("throughput"),
        _ => None,
    }
}

/// The `/chat/completions` body for one call.
pub fn body(r: &Request) -> Result<Value, String> {
    let content = if r.images.is_empty() {
        json!(r.prompt)
    } else {
        let mut parts = vec![json!({ "type": "text", "text": r.prompt })];
        for img in r.images {
            let url = format!("data:{};base64,{}", img.mime, base64::engine::general_purpose::STANDARD.encode(&img.bytes));
            parts.push(json!({ "type": "image_url", "image_url": { "url": url } }));
        }
        Value::Array(parts)
    };
    let mut body = json!({ "model": r.model, "messages": [{ "role": "user", "content": content }], "usage": { "include": true } });
    if r.makes_images {
        body["modalities"] = json!(["image", "text"]);
    }
    if let Some(p) = r.provider {
        body["provider"] = json!({ "order": [p], "allow_fallbacks": false });
    } else if let Some(sort) = sort_by(r.routing) {
        body["provider"] = json!({ "sort": sort });
    }
    if let Some(n) = r.max_tokens {
        body["max_tokens"] = json!(n);
    }
    Ok(body)
}

#[derive(Debug, Default, PartialEq)]
pub struct Answer {
    pub text: String,
    pub images: Vec<Vec<u8>>,
    pub cost: Option<f64>,
    pub provider: Option<String>,
}

/// A `/chat/completions` answer: its text, the pictures it drew, what it cost.
pub fn parse_answer(v: &Value) -> Result<Answer, String> {
    if let Some(e) = v.get("error") {
        return Err(e.get("message").and_then(Value::as_str).map_or_else(|| e.to_string(), str::to_string));
    }
    let message = v.pointer("/choices/0/message").ok_or("the answer has no message")?;
    let text = match message.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => parts.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    };
    let mut images = Vec::new();
    for img in message.get("images").and_then(Value::as_array).into_iter().flatten() {
        let Some(url) = img.pointer("/image_url/url").and_then(Value::as_str) else { continue };
        let Some((_, data)) = url.split_once(";base64,") else { continue };
        images.push(base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?);
    }
    Ok(Answer {
        text,
        images,
        cost: v.pointer("/usage/cost").and_then(Value::as_f64),
        provider: v.get("provider").and_then(Value::as_str).map(str::to_string),
    })
}

/// Where the n-th picture of an answer goes: `out` itself, then `out-2.png`…
/// With no `--out`, `ask-<time>.png` in the session's folder.
pub fn image_path(root: &Path, out: Option<&Path>, n: usize, stamp: &str) -> PathBuf {
    let base = out.map(Path::to_path_buf).unwrap_or_else(|| root.join(format!("ask-{stamp}.png")));
    if n == 0 {
        return base;
    }
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("ask");
    let ext = base.extension().and_then(|s| s.to_str()).unwrap_or("png");
    base.with_file_name(format!("{stem}-{}.{ext}", n + 1))
}

/// Why a call failed, and whether it may still have been billed: a request
/// that left but whose answer never came back may have been.
#[derive(Debug)]
pub struct Failed {
    pub message: String,
    pub maybe_billed: bool,
}

fn failed(message: String) -> Failed {
    Failed { message, maybe_billed: false }
}

/// Sends one call. No retry, ever: a call that failed on the way back may
/// still have been billed, and a second would bill again.
pub async fn send(base_url: &str, key: &str, body: &Value) -> Result<Value, Failed> {
    let resp = client(Duration::from_secs(300))
        .map_err(failed)?
        .post(format!("{base_url}/chat/completions"))
        .bearer_auth(key)
        .header("Content-Type", "application/json")
        .header("X-Title", "Too Many Terminals")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| Failed {
            message: format!("no answer from the provider ({e}); it may or may not have been billed, so it isn't retried"),
            // Refused before it left (no connection): not billed.
            maybe_billed: !e.is_connect() && !e.is_builder(),
        })?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| Failed { message: e.to_string(), maybe_billed: true })?;
    let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if !status.is_success() {
        let detail = parsed
            .pointer("/error/message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| text.chars().take(500).collect());
        return Err(failed(format!("the provider answered {}: {detail}", status.as_u16())));
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credits_left_are_bought_minus_spent() {
        let c = parse_credits(&json!({ "total_credits": 10.0, "total_usage": 2.5 })).unwrap();
        assert_eq!(c, json!({ "total": 10.0, "used": 2.5, "left": 7.5 }));
        assert!(parse_credits(&json!({ "error": "forbidden" })).is_none());
    }

    fn catalog_json() -> Value {
        json!({ "data": [
            { "id": "google/gemini-2.5-flash-image", "name": "Google: Nano Banana", "context_length": 32768,
              "architecture": { "input_modalities": ["image", "text"], "output_modalities": ["image", "text"] },
              "pricing": { "prompt": "0.0000003", "completion": "0.0000025", "image": "0.0000003", "image_output": "0.00003" },
              "supported_parameters": ["max_tokens"] },
            { "id": "deepseek/deepseek-v4.1-flash-1214", "name": "DeepSeek V4.1 Flash", "context_length": 1048576,
              "architecture": { "input_modalities": ["text"], "output_modalities": ["text"] },
              "pricing": { "prompt": "0.000000035", "completion": "0.0000005" },
              "supported_parameters": ["tools", "max_tokens"] },
            { "id": "openrouter/auto", "pricing": { "prompt": "-1", "completion": "-1" } },
        ]})
    }

    #[test]
    fn reads_the_catalog_and_leaves_out_what_cant_be_priced() {
        let list = parse_catalog(&catalog_json());
        assert_eq!(list.len(), 2);
        assert!(list[0].makes_images() && !list[0].tools);
        assert_eq!(list[0].image_output, 0.00003);
        assert!(!list[1].makes_images() && list[1].tools);
        assert_eq!(list[1].context, 1048576);
    }

    #[test]
    fn reads_a_models_providers() {
        let v = json!({ "data": { "endpoints": [
            { "provider_name": "Wafer", "tag": "wafer/mxfp4", "quantization": "mxfp4", "pricing": { "prompt": "0.000000066", "completion": "0.0000005" } },
            { "provider_name": "DeepSeek", "tag": "deepseek", "pricing": { "prompt": "0.00000015", "completion": "0.0000006" } },
        ]}});
        let e = parse_endpoints(&v);
        assert_eq!(e[0].tag, "wafer/mxfp4");
        assert_eq!(e[1].quantization, "unknown");
    }

    #[test]
    fn an_image_costs_what_the_measured_one_did() {
        let nb = &parse_catalog(&catalog_json())[0];
        // 1290 × $0.00003 = $0.0387, the first call's cost; plus a little for the prompt.
        let e = estimate(Some(nb), &[], 200, 0).unwrap();
        assert!((0.0387..0.04).contains(&e), "{e}");
        // A dearer recent call raises it; a cheaper one doesn't lower it.
        assert_eq!(estimate(Some(nb), &[0.01, 0.05, 0.03], 200, 0), Some(0.05));
        assert_eq!(estimate(Some(nb), &[0.001], 200, 0), Some(e));
        // A long prompt counts even after cheap calls.
        assert!(estimate(Some(nb), &[0.04], 400_000, 0).unwrap() > 0.06);
        assert_eq!(estimate(None, &[0.02], 200, 0), Some(0.02));
        assert_eq!(estimate(None, &[], 200, 0), None, "can't be priced");
    }

    #[test]
    fn max_usd_caps_a_text_answer_but_never_a_picture() {
        let list = parse_catalog(&catalog_json());
        let n = max_tokens(&list[1], 0.001, 400).unwrap();
        assert!((1900..2000).contains(&n), "{n}");
        assert_eq!(max_tokens(&list[1], 5.0, 400), None, "doesn't bind");
        assert_eq!(max_tokens(&list[0], 0.001, 400), None);
    }

    #[test]
    fn two_calls_cant_both_squeeze_under_the_limit() {
        // The only test touching the shared reservation, so nothing else moves it.
        let first = reserve(|| 1.0, 0.6, 2.0).unwrap();
        let second = reserve(|| 1.0, 0.6, 2.0);
        assert!(second.unwrap_err().contains("$0.60 in calls under way"));
        drop(first);
        assert!(reserve(|| 1.0, 0.6, 2.0).is_ok());
        assert!(reserve(|| 0.0, 0.01, 0.0).is_err(), "a limit of 0 stops every call");
        assert!(reserve(|| 0.0, 0.0, 0.0).is_err(), "even a free one");
    }

    #[test]
    fn spends_are_counted_by_local_day() {
        let now = chrono::Local::now();
        let yesterday = now - chrono::Duration::days(1);
        let calls = vec![
            Call { at: now.to_rfc3339(), cost: 0.04, ..Call::default() },
            Call { at: now.to_rfc3339(), cost: 0.01, ..Call::default() },
            Call { at: yesterday.to_rfc3339(), cost: 5.0, ..Call::default() },
        ];
        assert!((spent_on(&calls, today()) - 0.05).abs() < 1e-9);
    }

    #[test]
    fn the_log_round_trips_and_keeps_only_the_prompts_start() {
        let tmp = tempfile::tempdir().unwrap();
        let path = ledger_path(tmp.path());
        let call = Call { model: "m".into(), prompt: prompt_start(&"word ".repeat(100)), cost: 0.1, ..Call::default() };
        append(&path, &call).unwrap();
        append(&path, &call).unwrap();
        std::fs::write(&path, format!("{}not json\n", std::fs::read_to_string(&path).unwrap())).unwrap();
        let read = calls(&path);
        assert_eq!(read.len(), 2);
        assert_eq!(read[0].prompt.chars().count(), 81);
        assert!(read[0].prompt.ends_with('…'));
    }

    #[test]
    fn files_outside_the_session_folder_stay_there() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("project");
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("assets/sketch.png"), b"png").unwrap();
        std::fs::write(tmp.path().join("secret.png"), b"png").unwrap();
        std::fs::write(root.join("notes.txt"), b"txt").unwrap();

        assert!(input_file(&root, Path::new("assets/sketch.png")).is_ok());
        assert!(input_file(&root, &root.join("assets/sketch.png")).is_ok(), "absolute, inside");
        assert!(input_file(&root, Path::new("../secret.png")).unwrap_err().contains("outside"));
        assert!(input_file(&root, &tmp.path().join("secret.png")).unwrap_err().contains("outside"));
        assert!(input_file(&root, Path::new("notes.txt")).is_err(), "not a picture");
        assert!(input_file(&root, Path::new("missing.png")).is_err());

        assert!(output_file(&root, Path::new("assets/hero.png")).is_ok());
        assert!(output_file(&root, Path::new("../hero.png")).unwrap_err().contains("outside"));
        assert!(output_file(&root, Path::new("nowhere/hero.png")).is_err(), "no such folder");
        assert!(output_file(&root, Path::new("assets")).is_err(), "a folder");
    }

    #[test]
    fn a_picture_is_read_once_when_checked() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("a.png"), [1u8, 2]).unwrap();
        let img = input_file(tmp.path(), Path::new("a.png")).unwrap();
        std::fs::write(tmp.path().join("a.png"), [9u8; 50]).unwrap();
        assert_eq!(img.bytes, vec![1, 2], "what was checked is what's sent");
        std::fs::write(tmp.path().join("big.png"), vec![0u8; (MAX_IMAGE_BYTES + 1) as usize]).unwrap();
        assert!(input_file(tmp.path(), Path::new("big.png")).unwrap_err().contains("10 MB"));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_folder_is_followed_and_refused() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("project");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(tmp.path().join("secret.png"), b"png").unwrap();
        std::os::unix::fs::symlink(tmp.path().join("secret.png"), root.join("x.png")).unwrap();
        assert!(input_file(&root, Path::new("x.png")).unwrap_err().contains("outside"));
        assert!(output_file(&root, Path::new("x.png")).is_err());
    }

    #[test]
    fn the_body_pins_a_provider_and_asks_for_pictures() {
        let tmp = tempfile::tempdir().unwrap();
        let img = tmp.path().join("a.png");
        std::fs::write(&img, [1u8, 2, 3]).unwrap();
        let images = vec![input_file(tmp.path(), Path::new("a.png")).unwrap()];
        let b = body(&Request { model: "m", prompt: "hi", images: &images, provider: Some("wafer/mxfp4"), routing: "cheapest", makes_images: true, max_tokens: Some(10) }).unwrap();
        assert_eq!(b["provider"], json!({ "order": ["wafer/mxfp4"], "allow_fallbacks": false }));
        assert_eq!(b["modalities"], json!(["image", "text"]));
        assert_eq!(b["messages"][0]["content"][1]["image_url"]["url"], "data:image/png;base64,AQID");
        assert_eq!(b["max_tokens"], 10);
        let plain = body(&Request { model: "m", prompt: "hi", images: &[], provider: None, routing: "balanced", makes_images: false, max_tokens: None }).unwrap();
        assert!(plain.get("provider").is_none());
        let cheap = body(&Request { model: "m", prompt: "hi", images: &[], provider: None, routing: "cheapest", makes_images: false, max_tokens: None }).unwrap();
        assert_eq!(cheap["provider"], json!({ "sort": "price" }));
        assert_eq!(plain["messages"][0]["content"], "hi");
        assert!(plain.get("provider").is_none() && plain.get("modalities").is_none());
    }

    #[test]
    fn reads_an_answer_with_a_picture_and_its_cost() {
        let v = json!({ "provider": "Google", "usage": { "cost": 0.0387 }, "choices": [{ "message": {
            "content": "here", "images": [{ "image_url": { "url": "data:image/png;base64,AQID" } }] } }] });
        let a = parse_answer(&v).unwrap();
        assert_eq!(a, Answer { text: "here".into(), images: vec![vec![1, 2, 3]], cost: Some(0.0387), provider: Some("Google".into()) });
        assert_eq!(parse_answer(&json!({ "error": { "message": "No endpoints" } })).unwrap_err(), "No endpoints");
    }

    #[test]
    fn pictures_after_the_first_get_numbered() {
        let root = Path::new("/p");
        assert_eq!(image_path(root, Some(Path::new("/p/hero.png")), 0, "t"), Path::new("/p/hero.png"));
        assert_eq!(image_path(root, Some(Path::new("/p/hero.png")), 1, "t"), Path::new("/p/hero-2.png"));
        assert_eq!(image_path(root, None, 0, "123"), Path::new("/p/ask-123.png"));
    }

    /// One real call, pinned to a provider, through the same body and parser:
    /// `OPENROUTER_API_KEY=… cargo test live_call -- --ignored`. Costs ~$0.0001.
    #[tokio::test]
    #[ignore]
    async fn live_call() {
        let key = std::env::var("OPENROUTER_API_KEY").expect("OPENROUTER_API_KEY");
        let base = "https://openrouter.ai/api/v1";
        let model = "deepseek/deepseek-v4.1-flash-1214";
        let priced = catalog(base).await.unwrap().into_iter().find(|m| m.id == model).unwrap();
        let b = body(&Request { model, prompt: "Answer with one word: the capital of Latvia.", images: &[], provider: Some("wafer/mxfp4"), routing: "balanced",
            makes_images: false, max_tokens: max_tokens(&priced, 0.0005, 60) }).unwrap();
        let a = parse_answer(&send(base, &key, &b).await.map_err(|f| f.message).unwrap()).unwrap();
        eprintln!("{a:?}");
        assert!(a.text.contains("Riga"), "{}", a.text);
        assert!(a.cost.unwrap() > 0.0 && a.cost.unwrap() < 0.0005);
        assert!(key_limits(base, &key).await.is_some());
    }

    /// Puts a throwaway entry in the OS's real store and takes it out again:
    /// `cargo test os_store -- --ignored`.
    #[test]
    #[ignore]
    fn os_store_round_trips() {
        key_set("TMT_TEST_KEY", "  not-a-real-key-123  ").unwrap();
        assert_eq!(key_get("TMT_TEST_KEY").as_deref(), Some("not-a-real-key-123"));
        key_delete("TMT_TEST_KEY").unwrap();
        assert_eq!(key_get("TMT_TEST_KEY"), None);
        key_delete("TMT_TEST_KEY").unwrap();
        assert!(key_set("not a name", "k").is_err());
    }

    #[test]
    fn a_mask_never_shows_the_key() {
        assert_eq!(mask("sk-or-v1-0000000000000000000000000000000000000abc"), "sk-or-…abc");
        assert_eq!(mask("short"), "•••");
        assert!(valid_env_key("OPENROUTER_API_KEY"));
        assert!(!valid_env_key("PATH=x") && !valid_env_key(""));
    }
}
