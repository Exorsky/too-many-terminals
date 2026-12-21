use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// App-wide settings (currently: theming). Lives in `settings.json` next to
/// `workspace.json` — kept separate because the workspace file is rewritten
/// on every tab change. Custom themes are opaque JSON: their shape is owned
/// by the frontend (`src/lib/themes.ts`), which validates on load.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub selected_theme_id: String,
    pub custom_themes: Vec<serde_json::Value>,
    /// Show the Transcript button in the session tab strip, which opens the
    /// right side on its Transcript tab. Missing in older settings files →
    /// filled from `Default` (true), so it's opt-out, not opt-in.
    pub show_markdown_toggle: bool,
    /// A session seen for the first time shows its right side open; false
    /// starts it folded to the window edge. Defaults to true.
    pub right_side_open: bool,
    /// Hovering the folded right edge shows the right side over the
    /// terminal; false leaves that to a click. Defaults to true.
    pub right_side_hover: bool,
    /// Fire a desktop notification when an unfocused Claude session needs input
    /// or finishes. Defaults to true (opt-out) so it works out of the box.
    pub notifications_enabled: bool,
    /// Minutes an idle, off-screen Claude session may stay running before it's
    /// auto-slept. 0 disables auto-sleep. Defaults to 15.
    pub auto_sleep_minutes: u32,
    /// Agents are told about the app and may use it through `tmt`: list
    /// sessions, read recaps, open sessions, keep To-Dos (cli.rs). Off: they
    /// aren't told, and every `tmt` request is refused. Defaults to true.
    pub agent_control: bool,
    /// How often the sidebar re-reads token usage from disk. Defaults to 60.
    pub usage_refresh_seconds: u32,
    /// Hide the sidebar's search field and status chips, leaving the session
    /// list and a 4px spectrum. Defaults to false — the full list is the one
    /// a new workspace should get.
    pub compact_list: bool,
    /// Where a new session tab lands: "start" (left edge) or "afterCurrent".
    pub new_tab_position: String,
    /// File and folder paths in terminals and transcripts become links with a
    /// hover card. On by default — it only reads the local disk.
    pub path_links_enabled: bool,
    /// The Jira integration's own switch: off keeps the URL and keys but sends
    /// nothing and links nothing.
    pub jira_enabled: bool,
    /// Jira base URL; empty turns issue links off.
    pub jira_base_url: String,
    /// Project keys that count as issue keys. Empty means any `ABC-123`.
    pub jira_project_keys: Vec<String>,
    /// Name of the env var holding a Jira token — the name, never the value.
    pub jira_token_var: String,
    /// Project key → prompt template for a session started from one of its
    /// issues (`{key}`, `{summary}`, `{url}`). Missing means the ticket itself.
    pub jira_prompt_templates: BTreeMap<String, String>,
    /// Project directories pinned to the project rail, in the user's order.
    pub pinned_projects: Vec<String>,
    /// Show the recap section in the tab strip, left of Split. Off: no
    /// section, no model calls. Defaults to true.
    pub recap_enabled: bool,
    /// Use the summary Claude Code writes into the transcript when you come
    /// back. Free: nothing is called. Defaults to true.
    pub recap_use_away_summary: bool,
    /// A session whose turn ended with background shells or agents still
    /// running shows as "watching", not idle, and `tmt wait` waits for them.
    /// Defaults to true.
    pub watching_status: bool,
    /// A turn stopped by a rate or usage limit shows as "limited", not as
    /// needing you. Defaults to true.
    pub limited_status: bool,
    /// When we write our own recap at the end of a turn: "missing" (only
    /// where Claude Code's is missing or old), "onOpen" (only when the session
    /// or its recap is opened — the cheapest), "always" or "never".
    pub recap_own: String,
    /// "explain" (how it works, what is proven, what each choice does; written
    /// when the recap is opened) or "short" (where the session stands, written
    /// when `recap_own` says).
    pub recap_detail: String,
    /// Model that writes our recap: "sonnet", "haiku", or the id of one of the user's
    /// own Qwen models.
    pub recap_model: String,
    /// The language recaps are written in ("Russian"); empty for the one
    /// the user writes in.
    pub recap_language: String,
    /// Split a session into the separate questions asked in it, each open or
    /// done, with Reanalyze. Defaults to true.
    pub recap_topics: bool,
    /// Models agents may call through `tmt ask`, and on what terms
    /// (providers.rs). The models themselves are the user's Qwen list.
    pub providers: ProvidersSettings,
}

/// Settings › Providers. See docs/features/providers.md.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProvidersSettings {
    /// What happens before an agent's call: "ask" (it asks the person in the
    /// chat; the guide tells it to), "app" (the call waits for the person in
    /// the app) or "free" (none, within the limit).
    pub mode: String,
    /// What all agents together may spend in a day, in USD. 0 stops every call.
    pub daily_limit_usd: f64,
    /// Whether Qwen sessions may call models too.
    pub qwen_may_call: bool,
    /// Which provider serves a model that has none pinned: "balanced"
    /// (OpenRouter's own choice, weighing price, speed and reliability),
    /// "cheapest" or "fastest". For `tmt ask` and for sessions alike.
    pub routing: String,
    /// By model id (as in `~/.qwen/settings.json`): what the app knows of it.
    pub models: BTreeMap<String, ModelPolicy>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ModelPolicy {
    /// Agents may call it with `tmt ask`.
    pub agents: bool,
    /// An OpenRouter provider to pin it to (`wafer/mxfp4`), sent with no
    /// fallbacks; empty for any.
    pub provider: String,
    /// It answers with images.
    pub makes_images: bool,
    /// It can call tools, so it can run a session.
    pub tools: bool,
}

impl Default for ProvidersSettings {
    fn default() -> Self {
        Self { mode: "ask".to_string(), daily_limit_usd: 2.0, qwen_may_call: true, routing: "balanced".to_string(), models: BTreeMap::new() }
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            selected_theme_id: "charcoal-orange".to_string(),
            custom_themes: Vec::new(),
            show_markdown_toggle: true,
            right_side_open: true,
            right_side_hover: true,
            notifications_enabled: true,
            auto_sleep_minutes: 15,
            agent_control: true,
            usage_refresh_seconds: 300,
            compact_list: false,
            new_tab_position: "start".to_string(),
            path_links_enabled: true,
            jira_enabled: false,
            jira_base_url: String::new(),
            jira_project_keys: Vec::new(),
            jira_token_var: String::new(),
            jira_prompt_templates: BTreeMap::new(),
            pinned_projects: Vec::new(),
            recap_enabled: true,
            recap_use_away_summary: true,
            watching_status: true,
            limited_status: true,
            recap_own: "missing".to_string(),
            recap_detail: "explain".to_string(),
            recap_model: "sonnet".to_string(),
            recap_language: String::new(),
            recap_topics: true,
            providers: ProvidersSettings::default(),
        }
    }
}

fn settings_path(root: &Path) -> PathBuf {
    root.join("settings.json")
}

/// Reads saved settings, or the default if there's no file yet or it is
/// unreadable/corrupt.
pub fn load_settings(root: &Path) -> AppSettings {
    let Some(json) = fs::read_to_string(settings_path(root))
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
    else {
        return AppSettings::default();
    };
    // Before Jira had its own switch, a URL meant on — keep it on.
    let had_switch = json.get("jiraEnabled").is_some();
    let mut settings: AppSettings = serde_json::from_value(json).unwrap_or_default();
    if !had_switch && !settings.jira_base_url.is_empty() {
        settings.jira_enabled = true;
    }
    settings
}

pub fn save_settings(root: &Path, settings: &AppSettings) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(settings_path(root), json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_file_loads_default() {
        let tmp = tempfile::tempdir().unwrap();
        let settings = load_settings(tmp.path());
        assert_eq!(settings, AppSettings::default());
        assert_eq!(settings.selected_theme_id, "charcoal-orange");
    }

    #[test]
    fn corrupt_file_loads_default() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(settings_path(tmp.path()), "not json").unwrap();
        assert_eq!(load_settings(tmp.path()), AppSettings::default());
    }

    #[test]
    fn round_trips_through_save_and_load() {
        let tmp = tempfile::tempdir().unwrap();
        let settings = AppSettings {
            selected_theme_id: "my-theme".to_string(),
            custom_themes: vec![serde_json::json!({
                "id": "my-theme",
                "name": "My Theme",
                "colors": { "background": "#101010", "primary": "#ffcc00" }
            })],
            show_markdown_toggle: true,
            right_side_open: false,
            right_side_hover: false,
            notifications_enabled: false,
            auto_sleep_minutes: 30,
            usage_refresh_seconds: 15,
            compact_list: true,
            jira_base_url: "https://jira.example.com".to_string(),
            jira_project_keys: vec!["PROJ".to_string()],
            pinned_projects: vec!["/work/api".to_string()],
            ..AppSettings::default()
        };

        save_settings(tmp.path(), &settings).unwrap();
        assert_eq!(load_settings(tmp.path()), settings);
    }

    #[test]
    fn ui_prefs_default_true_when_absent() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(settings_path(tmp.path()), r#"{"selectedThemeId":"amber"}"#).unwrap();
        let settings = load_settings(tmp.path());
        assert_eq!(settings.selected_theme_id, "amber");
        assert!(settings.show_markdown_toggle);
        assert!(settings.right_side_open);
        assert!(settings.right_side_hover);
        assert!(settings.notifications_enabled);
        assert_eq!(settings.auto_sleep_minutes, 15);
        assert!(settings.agent_control);
        assert_eq!(settings.usage_refresh_seconds, 300);
        // An old file predates the recap keys — they load with their defaults.
        assert!(settings.recap_enabled);
        assert!(settings.recap_use_away_summary);
        assert!(settings.watching_status);
        assert!(settings.limited_status);
        assert_eq!(settings.recap_own, "missing");
        assert_eq!(settings.recap_detail, "explain");
        assert_eq!(settings.recap_model, "sonnet");
        assert!(settings.recap_topics);
        assert_eq!(settings.recap_language, "");
        // So does Providers: asking in the chat, $2 a day.
        assert_eq!(settings.providers.mode, "ask");
        assert_eq!(settings.providers.daily_limit_usd, 2.0);
        assert!(settings.providers.qwen_may_call);
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(settings_path(tmp.path()), "{}").unwrap();
        assert_eq!(load_settings(tmp.path()), AppSettings::default());
    }

    #[test]
    fn jira_url_without_a_switch_means_on() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(settings_path(tmp.path()), r#"{"jiraBaseUrl":"https://jira.example.com"}"#).unwrap();
        assert!(load_settings(tmp.path()).jira_enabled);
        fs::write(settings_path(tmp.path()), r#"{"jiraBaseUrl":"https://jira.example.com","jiraEnabled":false}"#).unwrap();
        assert!(!load_settings(tmp.path()).jira_enabled);
    }

    #[test]
    fn save_creates_missing_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("nested").join("dir");
        save_settings(&root, &AppSettings::default()).unwrap();
        assert!(settings_path(&root).exists());
    }
}
