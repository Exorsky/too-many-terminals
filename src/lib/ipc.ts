/**
 * The single seam between the frontend and the Tauri backend. Every
 * `invoke`/event/channel call lives here so components stay testable
 * (vitest mocks this one module) and payload encoding can change in
 * one place.
 */
import { invoke, Channel } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { openUrl, openPath, revealItemInDir } from '@tauri-apps/plugin-opener';
import { containingDir } from './utils';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification';
import type { AgentId, AppSettings, Recap, RecapTopic, SessionRecap, SessionWorktree, SessionHistoryEntry, SessionStat, SessionUsageStats, ShellOption, TabStatus, TranscriptHit, TranscriptTurn, WorkspaceState } from '@/types';

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface SpawnPtyOptions {
  tabId: string;
  /** "claude" or a shell id from listShells(). */
  kind: string;
  cwd: string;
  resumeSessionId?: string | null;
  cols: number;
  rows: number;
  onData: (data: Uint8Array) => void;
  /** Which agent, for kind "claude"; absent is Claude. */
  agent?: AgentId;
  /** Qwen's `--model`. */
  model?: string | null;
  /** Where `.env` is read from when it isn't `cwd` (a worktree's project). */
  envDir?: string | null;
  /** Opened by an agent (`tmt start`): Qwen runs without its memory subagents. */
  worker?: boolean;
  /** With `resumeSessionId`: a copy under a new id (`--fork-session`). */
  forkSession?: boolean;
}

export async function spawnPty(opts: SpawnPtyOptions): Promise<void> {
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = (buf) => opts.onData(new Uint8Array(buf));
  await invoke('pty_spawn', {
    tabId: opts.tabId,
    kind: opts.kind,
    cwd: opts.cwd,
    resumeSessionId: opts.resumeSessionId ?? null,
    cols: opts.cols,
    rows: opts.rows,
    onData: channel,
    agent: opts.agent ?? null,
    model: opts.model ?? null,
    envDir: opts.envDir ?? null,
    worker: opts.worker ?? false,
    forkSession: opts.forkSession ?? false,
  });
}

/** A Qwen server from the user's `~/.qwen/settings.json`, checked just now. */
export interface QwenModel {
  id: string;
  name: string;
  baseUrl: string;
  up: boolean;
}

export interface QwenModels {
  models: QwenModel[];
  /** What a bare `qwen` would start on (`model.name`). */
  defaultId: string | null;
}

export function qwenModels(): Promise<QwenModels> {
  return invoke<QwenModels>('qwen_models');
}

/** The same models from the file alone, without asking any server: instant.
 *  `up` is always false here. */
export function qwenModelList(): Promise<QwenModel[]> {
  return invoke<QwenModel[]>('qwen_model_list');
}

/** One model in a provider's catalog (OpenRouter's `/models`). Prices are USD
 *  per token; `image` per input image; `imageOutput` per output image token. */
export interface CatalogModel {
  id: string;
  name: string;
  context: number;
  takes: string[];
  makes: string[];
  tools: boolean;
  prompt: number;
  completion: number;
  image: number;
  imageOutput: number;
  request: number;
}

export function providerCatalog(baseUrl: string): Promise<CatalogModel[]> {
  return invoke<CatalogModel[]>('provider_catalog', { baseUrl });
}

/** One provider serving a model, as OpenRouter lists them. `tag` pins it. */
export interface ProviderEndpoint {
  tag: string;
  provider: string;
  quantization: string;
  prompt: number;
  completion: number;
}

export function providerEndpoints(baseUrl: string, id: string): Promise<ProviderEndpoint[]> {
  return invoke<ProviderEndpoint[]>('provider_endpoints', { baseUrl, id });
}

/** Where a provider key is and what it may still spend. The key itself never
 *  reaches the frontend: only its mask. */
export interface ProviderKeyStatus {
  /** "keychain" (the OS's store), "environment", "file" or null for none. */
  source: 'keychain' | 'environment' | 'file' | null;
  mask: string | null;
  limits: { limit: number | null; remaining: number | null; reset: string | null; usageToday: number | null; expiresAt: string | null;
    /** The account's credits (USD); null when this key may not see them. */
    credits?: { total: number; used: number; left: number } | null } | null;
}

export function providerKeyStatus(envKey: string, baseUrl: string): Promise<ProviderKeyStatus> {
  return invoke<ProviderKeyStatus>('provider_key_status', { envKey, baseUrl });
}

/** Puts a key in the OS's credential store. */
export function providerKeySet(envKey: string, key: string): Promise<void> {
  return invoke('provider_key_set', { envKey, key });
}

export function providerKeyDelete(envKey: string): Promise<void> {
  return invoke('provider_key_delete', { envKey });
}

/** Adds a model to `~/.qwen/settings.json`'s list (or renames it). */
export function providerAddModel(model: { id: string; name: string; baseUrl: string; envKey: string }): Promise<void> {
  return invoke('provider_add_model', model);
}

export function providerRemoveModel(id: string): Promise<void> {
  return invoke('provider_remove_model', { id });
}

/** One `tmt ask` call, as the log keeps it (`~/.tmt/asks.jsonl`). */
export interface ProviderCall {
  /** Ties it to its `provider-call-start`; empty in calls logged before ids. */
  id: string;
  /** Local time, RFC 3339. */
  at: string;
  /** The tab that asked. */
  session: string;
  model: string;
  name: string;
  provider: string | null;
  cost: number;
  seconds: number;
  /** The prompt's first 80 characters. */
  prompt: string;
  files: string[];
  error: string | null;
}

/** The calls `tabId` made (all, when null), newest first, and what all agents spent today. */
export function providerCalls(tabId: string | null): Promise<{ calls: ProviderCall[]; spentToday: number }> {
  return invoke('provider_calls', { tabId });
}

/** A local server from the Qwen list and what it's doing (`/health`, `/slots`). */
export interface LocalServer {
  name: string;
  baseUrl: string;
  up: boolean;
  model: string | null;
  maxContext: number | null;
  busy: boolean;
  ctxUsed: number | null;
  tokS: number | null;
  images: boolean;
}

export function localServers(): Promise<LocalServer[]> {
  return invoke<LocalServer[]>('local_servers');
}

/** Tokens in each session's context after its last answer, by tab id. */
export function sessionContexts(tabIds: string[]): Promise<Record<string, number>> {
  return invoke<Record<string, number>>('session_contexts', { tabIds });
}

/** A `tmt ask` call has left for the provider (after any approval). */
export interface ProviderCallStart {
  id: string;
  session: string;
  model: string;
  name: string;
  makesImages: boolean;
  estimate: number;
}

export function onProviderCallStart(callback: (call: ProviderCallStart) => void): Promise<UnlistenFn> {
  return listen<ProviderCallStart>('provider-call-start', (event) => callback(event.payload));
}

/** A call just finished: refresh what shows it. */
export function onProviderCall(callback: (call: ProviderCall) => void): Promise<UnlistenFn> {
  return listen<ProviderCall>('provider-call', (event) => callback(event.payload));
}

/** A session's stored recap, Claude's own away summary and its turn count.
 *  Reads only the disk. */
export function sessionRecap(tabId: string, agent: string, cwd: string, sessionId: string): Promise<SessionRecap> {
  return invoke<SessionRecap>('session_recap', { tabId, agent, cwd, sessionId });
}

/** The first message for a new session that takes up `topic` on its own,
 *  written by `model`. The topic itself is sent, not its index: the stored
 *  recap may have been rewritten since the popover showed it. */
export function topicBrief(
  tabId: string, agent: string, cwd: string, sessionId: string, model: string, language: string, topic: RecapTopic,
): Promise<string> {
  return invoke<string>('topic_brief', { tabId, agent, cwd, sessionId, model, language, topic });
}

/** Asks `model` ('haiku' or a model id from ~/.qwen/settings.json) for a fresh
 *  recap, from the last one plus new turns, or from the whole session when
 *  `full`; stores and returns it. */
export function refreshRecap(
  tabId: string, agent: string, cwd: string, sessionId: string, model: string, full: boolean, language: string, explain: boolean,
): Promise<Recap> {
  return invoke<Recap>('refresh_recap', { tabId, agent, cwd, sessionId, model, full, language, explain });
}

/** A worktree on a branch of its own, for a new session in `repo`. */
export function createWorktree(repo: string, name: string): Promise<SessionWorktree> {
  return invoke<SessionWorktree>('create_worktree', { repo, name });
}

/** `removed`, or `hasWork` when it holds work and `force` was false — then
 *  nothing was touched. */
export function removeWorktree(repo: string, wt: SessionWorktree, force: boolean): Promise<'removed' | 'hasWork'> {
  return invoke<'removed' | 'hasWork'>('remove_worktree', { repo, path: wt.path, branch: wt.branch, force });
}

export function writeToPty(tabId: string, data: string): void {
  // A write to a session closed a moment ago ("no such pty") has nowhere to go.
  invoke('pty_write', { tabId, data }).catch(() => {});
}

export function resizePty(tabId: string, cols: number, rows: number): void {
  void invoke('pty_resize', { tabId, cols, rows });
}

/** A command is running in this shell (always false on Windows). */
export function ptyBusy(tabId: string): Promise<boolean> {
  return invoke('pty_busy', { tabId });
}

export function killPty(tabId: string): void {
  void invoke('pty_kill', { tabId });
}

export function onPtyExit(callback: (tabId: string) => void): Promise<UnlistenFn> {
  return listen<{ tabId: string }>('pty-exit', (event) => callback(event.payload.tabId));
}

/** Fired once a freshly spawned (non-resumed) Claude tab's session id is
 *  learned from its transcript file, so it can be persisted for `--resume`. */
export function onClaudeSessionResolved(
  callback: (tabId: string, sessionId: string) => void,
): Promise<UnlistenFn> {
  return listen<{ tabId: string; sessionId: string }>('claude-session-resolved', (event) =>
    callback(event.payload.tabId, event.payload.sessionId));
}

/** Fired when Claude Code's own hooks (PreToolUse/Stop/Notification/
 *  SessionStart) report a Claude tab's live state. */
export function onTabStatus(
  callback: (tabId: string, status: TabStatus, detail?: string) => void,
): Promise<UnlistenFn> {
  return listen<{ tabId: string; status: TabStatus; detail?: string }>('claude-tab-status', (event) =>
    callback(event.payload.tabId, event.payload.status, event.payload.detail));
}

/** Fired by the PostToolUse hook when a tool call changed something outside
 *  the machine (see docs/features/session-activity.md). */
export function onTabWrite(callback: (tabId: string, label: string) => void): Promise<UnlistenFn> {
  return listen<{ tabId: string; label: string }>('claude-tab-write', (event) =>
    callback(event.payload.tabId, event.payload.label));
}

/** One session's tokens, tool counts and writes, read from its transcript.
 *  `null` until Claude Code has written one. */
export function getSessionActivity(cwd: string, sessionId: string): Promise<SessionStat | null> {
  return invoke('get_session_activity', { cwd, sessionId });
}

/** Fired once a background `claude -p` call has generated a short title for
 *  a Claude tab from its first prompt. */
/** A `tmt start` from an agent inside a session (cli.rs). */
export interface CliStartRequest {
  requestId: string;
  parentTabId: string;
  agent: AgentId;
  model: string | null;
  name: string | null;
  branch: boolean;
  /** `--cwd`: an existing folder to run in, checked by the CLI. */
  cwd?: string | null;
  prompt: string;
}

export function onCliStart(callback: (req: CliStartRequest) => void): Promise<UnlistenFn> {
  return listen<CliStartRequest>('cli-start', (event) => callback(event.payload));
}

/** Any other `tmt` request that needs the sessions or the To-Dos — answered by
 *  `lib/agent-cli.ts`. `access` is the backend asking whether the caller may
 *  read, or write to, a session. */
export interface CliRequest {
  requestId: string;
  /** The session whose agent asks. */
  tabId: string;
  op: 'list' | 'todo' | 'recap' | 'search' | 'access' | 'caller' | 'approve';
  data: Record<string, unknown> | null;
}

export function onCliRequest(callback: (req: CliRequest) => void): Promise<UnlistenFn> {
  return listen<CliRequest>('cli-request', (event) => callback(event.payload));
}

/** The answer to a `tmt` request: what it asked for, or `{ error }`. */
export function cliReply(requestId: string, reply: Record<string, unknown>): Promise<void> {
  return invoke('cli_reply', { requestId, reply });
}

/** False for a session its agent hasn't written a transcript for yet (no
 *  message sent): `--resume` would find nothing, so it isn't put to sleep. */
export function hasTranscript(tabId: string): Promise<boolean> {
  return invoke<boolean>('has_transcript', { tabId });
}

export function onTabNamed(
  callback: (tabId: string, name: string) => void,
): Promise<UnlistenFn> {
  return listen<{ tabId: string; name: string }>('claude-tab-named', (event) =>
    callback(event.payload.tabId, event.payload.name));
}

export function listShells(): Promise<ShellOption[]> {
  return invoke('list_shells');
}

export function homeDir(): Promise<string> {
  return invoke('home_dir');
}

/** Native folder picker. Resolves null if the user cancels. */
export async function pickFolder(defaultPath?: string | null): Promise<string | null> {
  const result = await openDialog({ directory: true, multiple: false, defaultPath: defaultPath ?? undefined });
  return typeof result === 'string' ? result : null;
}

export function listSessions(projectDir: string): Promise<SessionHistoryEntry[]> {
  return invoke('list_sessions', { projectDir });
}

/** Full-text search over every transcript on disk, newest session first. */
export function searchTranscripts(query: string, limit?: number): Promise<TranscriptHit[]> {
  return invoke('search_transcripts', { query, limit });
}

export function deleteSession(projectDir: string, sessionId: string): Promise<void> {
  return invoke('delete_session', { projectDir, sessionId });
}

/** Full transcript of a past session, parsed into ordered turns for reading. */
/** Changes when the transcript does; null when there is none. One `stat`. */
export function transcriptStamp(projectDir: string, sessionId: string): Promise<string | null> {
  return invoke('transcript_stamp', { projectDir, sessionId });
}

export function readTranscript(projectDir: string, sessionId: string): Promise<TranscriptTurn[]> {
  return invoke('read_transcript', { projectDir, sessionId });
}

/** Exports a session's transcript to a file the user picks, to hand off to
 *  another machine. Resolves to the file written, or null if they cancel the save dialog.
 *  `onPicked` runs once a file is chosen, before the copy. See
 *  docs/features/session-transfer.md. */
export async function exportSession(projectDir: string, sessionId: string, onPicked?: (dest: string) => void): Promise<string | null> {
  const dest = await saveDialog({
    defaultPath: `${sessionId}.jsonl`,
    filters: [{ name: 'Session transcript', extensions: ['jsonl'] }],
  });
  if (!dest) return null;
  onPicked?.(dest);
  await invoke('export_session', { projectDir, sessionId, dest });
  return dest;
}

/** Imports a transcript file received from another machine into `projectDir`,
 *  returning the session id to resume — or null if the user cancels the picker. */
export async function importSession(projectDir: string, onPicked?: (src: string) => void): Promise<string | null> {
  const src = await openDialog({
    multiple: false,
    filters: [{ name: 'Session transcript', extensions: ['jsonl'] }],
  });
  if (typeof src !== 'string') return null;
  onPicked?.(src);
  return invoke('import_session', { projectDir, src });
}

/** Per-session aggregates for the Home dashboard (turns, tokens, commands,
 *  model), scanned from this project's transcripts — see
 *  docs/features/home-screen.md. */
export function getSessionStats(projectDir: string): Promise<SessionStat[]> {
  return invoke('get_session_stats', { projectDir });
}

/** The official 5-hour session and 7-day week rate-limit windows, read from
 *  the usage data Claude Code caches in ~/.claude.json — see
 *  docs/features/usage-meter.md. */
export function getSessionUsageStats(): Promise<SessionUsageStats> {
  return invoke('get_session_usage_stats');
}

export function openExternal(url: string): void {
  void openUrl(url);
}

/** Opens a directory in the OS file manager (Explorer/Finder/file manager). */
export function openDirectory(dir: string): void {
  void openPath(dir);
}

/** Opens the folder holding `path` in the OS file manager, with `path`
 *  selected — a file or a folder alike.
 *
 *  Selecting needs the platform's help (Finder, Explorer, or a Linux file
 *  manager speaking org.freedesktop.FileManager1 / the desktop portal). A
 *  bare window manager may offer neither, so a failed reveal still opens the
 *  folder — the same way "Open directory" does — rather than doing nothing. */
export function revealInFileManager(path: string): void {
  revealItemInDir(path)
    .catch(() => openPath(containingDir(path)))
    .catch(() => {});
}

/** What the OS calls its file manager, for menu labels. */
export function fileManagerName(): string {
  const ua = navigator.userAgent;
  if (ua.includes('Mac')) return 'Finder';
  if (ua.includes('Windows')) return 'Explorer';
  return 'file manager';
}

/** Hands a live session off to the VS Code Claude Code extension: opens/
 *  focuses VS Code on `cwd`, then resumes `sessionId` there via the
 *  extension's own deep link. Both tools share the same transcript file, so
 *  there's nothing to transfer — see docs/features/vscode-handoff.md. */
export function openInVscode(cwd: string, sessionId: string): Promise<void> {
  return invoke('open_in_vscode', { cwd, sessionId });
}

/** Ensures the OS notification permission is granted, asking once if needed.
 *  Cached after the first resolution. Resolves false if denied or unavailable. */
let notificationPermission: boolean | null = null;
export async function ensureNotificationPermission(): Promise<boolean> {
  if (notificationPermission !== null) return notificationPermission;
  try {
    let granted = await isPermissionGranted();
    if (!granted) granted = (await requestPermission()) === 'granted';
    notificationPermission = granted;
  } catch {
    notificationPermission = false;
  }
  return notificationPermission;
}

/** Fires a desktop notification. No-ops (swallows) if permission isn't granted
 *  or the platform can't deliver it. */
export async function notify(title: string, body: string): Promise<void> {
  if (!(await ensureNotificationPermission())) return;
  try {
    sendNotification({ title, body });
  } catch {
    /* delivery is best-effort */
  }
}

/** Deep link to the OS notification settings pane, or null where there is
 *  no stable one (Linux desktops vary). */
function systemNotificationSettingsUrl(): string | null {
  const ua = navigator.userAgent;
  if (ua.includes('Mac')) return 'x-apple.systempreferences:com.apple.preference.notifications';
  if (ua.includes('Windows')) return 'ms-settings:notifications';
  return null;
}

export function canOpenSystemNotificationSettings(): boolean {
  return systemNotificationSettingsUrl() !== null;
}

/** Opens the OS notification settings for the user to allow the app. The
 *  plugin can't detect a system-side block (it reports "granted" on desktop
 *  even when the OS drops the toast), so this is the recovery path. */
export function openSystemNotificationSettings(): void {
  const url = systemNotificationSettingsUrl();
  if (url) void openUrl(url);
}

export function loadWorkspace(): Promise<WorkspaceState> {
  return invoke('load_workspace');
}

export function saveWorkspace(state: WorkspaceState): Promise<void> {
  return invoke('save_workspace', { state });
}

/** Creates (idempotently) a scratch session's own working directory under
 *  `~/.tmt/scratch`, returning its absolute path — see
 *  docs/features/scratch-sessions.md. */
export function createScratchDir(sessionId: string): Promise<string> {
  return invoke('create_scratch_dir', { sessionId });
}

/** To-Dos, stored opaquely by the backend — the shape is owned by
 *  `src/lib/tasks.ts`, which validates on load. */
export function loadTasks(): Promise<unknown[]> {
  return invoke('load_tasks');
}

export function saveTasks(tasks: unknown[]): Promise<void> {
  return invoke('save_tasks', { tasks });
}

export function loadSettings(): Promise<AppSettings> {
  return invoke('load_settings');
}

export function saveSettings(settings: AppSettings): Promise<void> {
  return invoke('save_settings', { settings });
}

export interface GitStatus {
  /** The repo's top-level folder. */
  root: string;
  /** null when HEAD is detached. */
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Changed files, paths relative to `root`. Code: M A D R U(ntracked) C(onflict). */
  files: { path: string; code: string }[];
}

/** Git status of the repo `dir` is in; null outside a repo or without git. */
export function gitStatus(dir: string): Promise<GitStatus | null> {
  return invoke('git_status', { dir });
}

export interface FileStat { path: string; code: string; added: number; deleted: number }

export interface GitCommit {
  oid: string;
  short: string;
  parents: string[];
  /** Branch/tag names pointing here, HEAD first. */
  refs: string[];
  subject: string;
  /** Unix seconds. */
  time: number;
  files: FileStat[];
}

export interface GitChanges {
  uncommitted: FileStat[];
  commits: GitCommit[];
  /** The start is no longer an ancestor of HEAD: commits can't be attributed. */
  diverged: boolean;
}

export function gitHead(dir: string): Promise<string | null> {
  return invoke('git_head', { dir });
}

export function gitChanges(dir: string, since: string | null): Promise<GitChanges | null> {
  return invoke('git_changes', { dir, since });
}

export function gitGraph(dir: string): Promise<GitCommit[] | null> {
  return invoke('git_graph', { dir });
}

export function gitFileDiff(dir: string, path: string, commit: string | null): Promise<string | null> {
  return invoke('git_file_diff', { dir, path, commit });
}

export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  /** "new" | "indeterminate" | "done" — Jira's status category. */
  statusCategory: string;
  assignee: string | null;
  reporter: string | null;
  priority: string | null;
  created: string | null;
  updated: string | null;
  /** Author of the latest comment when it isn't the assignee — someone
   *  answered. Only in My issues results. */
  replyFrom?: string | null;
  replyAt?: string | null;
  /** Description and latest comment, when the search carried them. */
  detail?: JiraIssueDetail | null;
}

/** One Jira issue, read-only. The backend reads the URL and token variable
 *  from saved settings; rejects with a human-readable reason. */
export function jiraIssue(key: string): Promise<JiraIssue> {
  return invoke('jira_issue', { key });
}

export interface JiraIssueDetail {
  description: string | null;
  comment: { author: string | null; created: string | null; body: string } | null;
}

/** An issue's description and latest comment, read-only. */
export function jiraIssueDetail(key: string): Promise<JiraIssueDetail> {
  return invoke('jira_issue_detail', { key });
}

/** Open issues assigned to the token's owner, most recently updated first. */
export function jiraMyIssues(): Promise<JiraIssue[]> {
  return invoke('jira_my_issues');
}

/** Where a token variable resolves from (environment, Keychain, ~/.claude/settings.json), or null. */
export function jiraTokenFound(variable: string): Promise<string | null> {
  return invoke('jira_token_found', { var: variable });
}

/** One level of a directory (folders first, then files, alphabetical). */
export function listDir(dir: string): Promise<DirEntry[]> {
  return invoke('list_dir', { dir });
}

/** Reads a file as text for the file viewer. Rejects binary or oversized files. */
export function readFile(path: string): Promise<string> {
  return invoke('read_file', { path });
}

/** A file's raw bytes (≤ 4 MB) — an image for a hover preview. */
export function readFileBytes(path: string): Promise<ArrayBuffer> {
  return invoke('read_file_bytes', { path });
}

/** A path named in terminal output or a transcript that exists on disk. */
export interface PathInfo {
  /** Absolute, with `.` and `..` folded. */
  path: string;
  isDir: boolean;
  size: number;
}

/** Resolves each of `paths` the way a shell in `cwd` would (`~`, relative,
 *  absolute) — `null` where nothing exists. One answer per path, in order. */
export function statPaths(cwd: string, paths: string[]): Promise<(PathInfo | null)[]> {
  return invoke('stat_paths', { cwd, paths });
}

/** Opens a file or folder with whatever the OS opens it with. */
export function openWithSystem(path: string): void {
  void openPath(path);
}

/** Overwrites a file. `root` must be the project folder it was opened from —
 *  the backend refuses to write outside it. */
export function writeFile(path: string, root: string, contents: string): Promise<void> {
  return invoke('write_file', { path, root, contents });
}

/** Which file a variable wins from. `dotenv` is applied by this app and reaches
 *  every tab; the rest are applied by Claude Code and reach Claude tabs only. */
export type EnvSource = 'dotenv' | 'global' | 'project' | 'local';

export interface EnvVar {
  name: string;
  source: EnvSource;
}

export interface EnvReport {
  /** Every variable a session opened here will hold, alphabetical. */
  vars: EnvVar[];
  /** Names the `.env` set that the app reserves for itself (PATH, TERM, …). */
  refused: string[];
  /** The folder has a `.env` that couldn't be read. */
  unreadable: boolean;
  /** This folder contributes credentials of its own — i.e. from something
   *  other than the global settings file, which applies to every folder. */
  folderScoped: boolean;
}

/** Every credential a session opened in `dir` will hold, and where each comes
 *  from. Values never cross this boundary; see docs/features/env-loading.md. */
export function envNames(dir: string): Promise<EnvReport> {
  return invoke('env_names', { dir });
}

/** Removes just this app's hook entries from a project's
 *  `.claude/settings.local.json` (leaves any user-authored hooks alone). */
export function uninstallHooks(cwd: string): Promise<void> {
  return invoke('uninstall_hooks', { cwd });
}
