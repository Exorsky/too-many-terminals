mod activity;
mod cli;
mod claude;
mod commands;
mod dotenv;
mod editor;
mod env_sources;
mod files;
mod git;
mod hook_server;
mod hooks;
mod jira;
mod namer;
mod providers;
mod pty;
mod qwen;
mod recap;
mod recap_model;
mod session_history;
mod session_stats;
mod session_transfer;
mod session_usage;
mod settings;
mod tasks;
mod shell;
mod workspace;
mod worktree;

use pty::PtyManager;
use tauri::Manager;

pub use hooks::run_hook_client;
pub use cli::{cli_args, run as run_cli};

/// The hook pipe path is fixed for this process's lifetime (keyed by PID) —
/// computed once at startup and shared between the server (which binds it)
/// and `pty_spawn` (which tells each Claude child where to send messages).
pub struct HookEnv {
    pub pipe_path: String,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(PtyManager::default())
        .manage(cli::Cli::default())
        .setup(|app| {
            // A dev run and an installed build look identical once they're both
            // open — mark the debug one so you always know which is which.
            if cfg!(debug_assertions) {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_title("Too Many Terminals (Dev)");
                }
            }
            let handle = app.handle().clone();
            let pipe_path = hook_server::pipe_path();
            let naming_queue = namer::NamingQueue::spawn(handle.clone());
            hook_server::start(handle, naming_queue, pipe_path.clone());
            // Qwen Code reads hooks from the user's settings, not per project —
            // see hooks::install_qwen_hooks. Once per launch, off the UI thread.
            // The login shell's PATH (`$SHELL -lc`, macOS/Linux) is asked for
            // on the first spawn, which runs on the main thread: warm it now
            // so opening the first session doesn't freeze the window.
            std::thread::spawn(|| { claude::login_shell_path(); });
            std::thread::spawn(|| {
                if let (Some(home), Ok(exe)) = (dirs::home_dir(), std::env::current_exe()) {
                    if let Err(e) = hooks::install_qwen_hooks(&home.join(".qwen"), &hooks::qwen_exe_path(&exe.to_string_lossy())) {
                        eprintln!("qwen hooks not installed: {e}");
                    }
                }
            });
            app.manage(HookEnv { pipe_path });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::pty_spawn,
            commands::qwen_models,
            commands::qwen_model_list,
            commands::provider_catalog,
            commands::provider_endpoints,
            commands::provider_key_status,
            commands::provider_key_set,
            commands::provider_key_delete,
            commands::provider_add_model,
            commands::provider_remove_model,
            commands::provider_calls,
            commands::local_servers,
            commands::session_contexts,
            commands::session_recap,
            commands::refresh_recap,
            commands::topic_brief,
            commands::cli_reply,
            commands::has_transcript,
            commands::create_worktree,
            commands::remove_worktree,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_busy,
            commands::pty_kill,
            commands::list_shells,
            commands::open_in_vscode,
            commands::env_names,
            commands::home_dir,
            commands::list_sessions,
            commands::delete_session,
            commands::read_transcript,
            commands::transcript_stamp,
            commands::search_transcripts,
            commands::export_session,
            commands::import_session,
            commands::get_session_stats,
            commands::get_session_activity,
            commands::get_session_usage_stats,
            commands::load_workspace,
            commands::save_workspace,
            commands::create_scratch_dir,
            commands::load_tasks,
            commands::save_tasks,
            commands::load_settings,
            commands::save_settings,
            commands::uninstall_hooks,
            commands::list_dir,
            commands::read_file,
            commands::read_file_bytes,
            commands::stat_paths,
            commands::write_file,
            commands::git_status,
            commands::git_head,
            commands::git_changes,
            commands::git_graph,
            commands::git_file_diff,
            commands::jira_issue,
            commands::jira_my_issues,
            commands::jira_issue_detail,
            commands::jira_token_found,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Whatever else is still shutting down, the process ends. A
                // hang here once left the app running without a window, its
                // sessions' agents alive — see PtyManager::kill_all.
                std::thread::spawn(|| {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    std::process::exit(0);
                });
                app.state::<PtyManager>().kill_all();
            }
        });
}
