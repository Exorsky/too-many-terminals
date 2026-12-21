export type TabKind = 'claude' | 'shell' | 'file';

/** Which agent runs in a `kind: 'claude'` tab — that kind means "an agent's
 *  terminal". Absent on a tab means Claude, so nothing saved before Qwen
 *  needs migrating. See docs/features/qwen.md. */
export type AgentId = 'claude' | 'qwen';

/** A session's own git worktree, made by the app (`worktree.rs`). */
export interface SessionWorktree {
  path: string;
  branch: string;
}

/** The two product modes. Projects are deliberately not one of them — a
 *  project organizes sessions and tasks, it isn't a place you navigate to.
 *  See docs/architecture.md. */
export type AppView = 'sessions' | 'todo' | 'jira';

/** The tools that belong to the session you're in. Not sessions-as-tabs: one
 *  session owns a Claude process, a shell in the same directory, and a view of
 *  its files. See docs/features/session-workspace.md. */
export type SessionTool = 'claude' | 'shell' | 'files';

/** Where a newly opened session tab lands on the strip. */
export type NewTabPosition = 'start' | 'afterCurrent';

/** When we write a recap of our own: only where Claude Code's is missing or
 *  old, after every turn, or never. */
export type RecapOwn = 'missing' | 'onOpen' | 'always' | 'never';

/** 'short' says where the session stands; 'explain' how it works, what is
 *  proven and what each choice does — written when the recap is opened. */
export type RecapDetail = 'short' | 'explain';

/** How a tab is being shown: the terminal alone, its transcript alone, or both
 *  side by side. Lives here rather than on SessionControls because App and
 *  PaneView both have to agree on it — see `sessionModeOf` in lib/tabs.ts. */

/** Live state of a Claude tab, learned from Claude Code's own hooks
 *  (SessionStart/PreToolUse/Stop/Notification). Meaningless for shell tabs,
 *  which never emit hook events. */
/** `watching`: the turn is over but background shells or agents still run.
 *  `limited`: a rate or usage limit stopped the turn. See tab-status-and-naming.md. */
export type TabStatus = 'new' | 'working' | 'idle' | 'requires_response' | 'watching' | 'limited';

export interface Tab {
  id: string;
  kind: TabKind;
  name: string;
  /** Shell id from ShellOption (e.g. "powershell", "cmd") — null for claude tabs. */
  shellId: string | null;
  /** Where the process actually runs. A project session runs in the project
   *  folder; a scratch session runs in its own directory under `~/.tmt/scratch`. */
  cwd: string;
  /** Which project this session is filed under — `null` is the Inbox.
   *
   *  Deliberately separate from `cwd`: filing a scratch session under a project
   *  must not move a live working directory, because Claude Code keys a
   *  transcript by that path and moving it would orphan the conversation.
   *  See docs/features/scratch-sessions.md. */
  projectDir: string | null;
  /** Out of the main list but not gone: still in the workspace, resumable from
   *  the sidebar's Archived group. Its pty is killed when it's archived. */
  archived?: boolean;
  /** Claude session id when resuming a past session. */
  resumeSessionId: string | null;
  /** Which agent; absent is Claude. */
  agent?: AgentId;
  /** Qwen only: the server it runs on, as `qwen --model` takes it. */
  model?: string;
  /** Set when the session runs in a worktree of its own: `cwd` is then its
   *  path, and `projectDir` the project it was made from. */
  worktree?: SessionWorktree;
  /** The session whose agent opened this one with `tmt start` — the sidebar
   *  nests it under that one. A fork you made sits there too. */
  parentId?: string;
  /** A fork of a recap topic: made by you, not an agent. */
  fork?: TabFork;
  /** True once the underlying pty process has exited. */
  exited: boolean;
  status: TabStatus;
  /** True for a restored-workspace tab whose pty hasn't been spawned yet — it
   *  stays a lightweight placeholder (no shell/claude process) until first
   *  shown as a live terminal. Absent/false for normally-spawned tabs. */
  dormant?: boolean;
  /** Absolute file path — set only for kind === 'file'. */
  path?: string;
  /** True when a file tab has unsaved editor changes. */
  dirty?: boolean;
  /** User-pinned to the sidebar's Pinned section, independent of folder or status. */
  pinned?: boolean;
  /** HEAD of the session's repo when it started: what the Changes panel's
   *  "This session" is measured from. Absent outside a repo. */
  gitStart?: string | null;
  /** Epoch ms of the last status transition — powers the elapsed-time label
   *  on working/requires_response rows. */
  statusChangedAt?: number;
  /** Epoch ms this tab was opened, for sessions started in this run. Absent on
   *  a restored tab on purpose: restoring them all at launch would stamp them
   *  with the same instant and bury the real order, so those fall back to their
   *  transcript's mtime instead. See `recencyOf` in Sidebar.tsx. */
  createdAt?: number;
  /** While `working`, a short "what Claude is doing right now" label from the
   *  PreToolUse hook (e.g. "editing Sidebar.tsx"). While `requires_response`,
   *  what it is asking (`askDetail`). Cleared on any other status. */
  statusDetail?: string;
  /** You stopped the turn (Esc): `requires_response`, but with its input
   *  free — no permission prompt is up. Cleared by the next status. */
  interrupted?: boolean;
  /** Tool calls that changed something outside the machine — a Jira comment,
   *  a push, an MCP send — counted by the PostToolUse hook. Persisted; the
   *  inspector's Activity list reads the full detail from the transcript. */
  writes?: number;
  /** True right after a working → idle transition, until the tab is selected
   *  (seen) or starts working again — powers the "Just finished" strip. */
  justFinished?: boolean;
}

/** A shell available on the current OS, provided by the Rust backend. */
export interface ShellOption {
  id: string;
  label: string;
  command: string;
}

export const PROJECT_COLORS = [
  { name: 'blue',   hue: 210 },
  { name: 'green',  hue: 140 },
  { name: 'orange', hue: 30  },
  { name: 'purple', hue: 270 },
  { name: 'teal',   hue: 180 },
  { name: 'red',    hue: 0   },
  { name: 'pink',   hue: 330 },
  { name: 'yellow', hue: 55  },
] as const;

/** Sequential per-project accent color, in the order folders were added. */
export function projectHue(index: number): number {
  return PROJECT_COLORS[index % PROJECT_COLORS.length].hue;
}

// --- Session usage (the official 5-hour / 7-day rate-limit windows, fetched
// live from the same endpoint Claude Code's own /usage uses) ---

export interface UsageWindow {
  /** Percent of the window consumed, 0-100. */
  percent: number;
  /** ISO time the window resets. */
  resetsAtIso: string;
}

export interface SessionUsageStats {
  /** False when neither the API nor the cache had anything to report. */
  available: boolean;
  /** The 5-hour session window. */
  session: UsageWindow | null;
  /** The 7-day weekly window. */
  week: UsageWindow | null;
  /** Unix ms these numbers were fetched. */
  fetchedAtMs: number | null;
  /** True when the live fetch failed and this fell back to Claude Code's
   *  cache — which can be badly stale, so the UI says so. */
  fromCache: boolean;
}

// --- Session history (past Claude Code sessions for the current project) ---

export interface SessionHistoryEntry {
  sessionId: string;
  /** Short preview of the first real user message, for identification. */
  preview: string;
  /** ISO timestamp of the session file's last write. */
  lastUsedIso: string;
}

/** One past session whose transcript contains the search query.
 *
 *  Carries its own `projectDir` because a hit can come from a project that
 *  isn't open — search covers every transcript on disk, not just the folders
 *  currently in the sidebar. */
export interface TranscriptHit {
  sessionId: string;
  /** The directory Claude was started in, recovered from the transcript. */
  projectDir: string;
  /** Text around the match, already whitespace-collapsed and clipped. */
  snippet: string;
  /** Which side of the conversation matched: 'user' or 'assistant'. */
  role: string;
  /** Matches in this session, capped — a bigger number only means "lots". */
  matchCount: number;
  lastUsedIso: string;
}

// --- Session stats (per-session aggregates for the Home dashboard, scanned
// from the same transcripts session history reads) ---

export interface SessionStat {
  sessionId: string;
  /** File mtime — buckets the session onto a day. */
  lastUsedIso: string;
  /** First / last message timestamp — session duration + time-of-day. */
  startedIso: string | null;
  endedIso: string | null;
  /** Prompts you actually typed (real, non-synthetic user messages). */
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** Model that produced the most output this session, if any. */
  model: string | null;
  /** First real prompt, for the hover caption. */
  preview: string;
  /** First token of every shell call, counted: `[["git", 12], ...]`. */
  commands: [string, number][];
  /** Successful tool calls that changed something outside the machine. */
  writes: { atIso: string | null; label: string }[];
  reads: number;
  edits: number;
  shell: number;
}

// --- Transcript reading (a past session rendered as a document) ---

/** A renderable piece of a turn. `text` carries Markdown; `tool` is a
 *  collapsed tool call (name + one-line argument). */
export type TranscriptBlock =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; detail: string };

export interface TranscriptTurn {
  role: 'user' | 'assistant';
  timestamp: string | null;
  blocks: TranscriptBlock[];
  /** Which turn this prompt begins, as a recap counts them. */
  turn?: number | null;
}

// --- Workspace persistence (restores open tabs across app launches) ---

export interface SavedTab {
  /** Stable across restarts, so a To-Do that links a session still points at
   *  it next launch. Absent in files written before it existed. */
  id?: string;
  kind: TabKind;
  name: string;
  shellId: string | null;
  resumeSessionId: string | null;
  /** The session's working directory. */
  cwd: string;
  /** Which project it's filed under; `null`/absent is the Inbox. Absent means
   *  the file predates the field, and `restoreTab` derives one from `cwd`. */
  projectDir?: string | null;
  archived?: boolean;
  /** User-pinned to the top of its group. */
  pinned?: boolean;
  gitStart?: string | null;
  writes?: number;
  agent?: AgentId;
  model?: string;
  worktree?: SessionWorktree;
  parentId?: string;
  fork?: TabFork;
}

/** Where a forked session came from. `copy`: it starts as a copy of the
 *  session `from` (`--resume from --fork-session`) — until its agent reports
 *  an id of its own, `resumeSessionId` is still `from`, and every spawn till
 *  then must fork again rather than resume the original. Saved, so a restart
 *  in that window doesn't turn the fork back into its parent. */
export interface TabFork {
  from: string;
  copy?: boolean;
  /** The recap topic this fork was taken from, so its session can link back
   *  to it in the Recap popover instead of offering Fork again. */
  topic?: { title: string; fromTurn: number };
}

export interface WorkspaceState {
  /** Open project folders, in the order they were added. */
  projects: string[];
  collapsed: boolean;
  tabs: SavedTab[];
  /** Session id → the name that session was last known by. Kept apart from
   *  `tabs` so closing a tab doesn't erase it — History, the sidebar, and a
   *  resumed tab all read the same name. Absent in files saved before it
   *  existed, hence optional. */
  sessionNames?: Record<string, string>;
}

// --- To-Dos (docs/features/todo.md) ---

export type TaskPriority = 'low' | 'medium' | 'high';

/** A thing you want to do. Deliberately not a work item: no assignee, no
 *  status workflow, no estimate. `sessionIds` is the only Claude-shaped field
 *  and it's optional — a task never has to become a session. */
export interface Task {
  id: string;
  title: string;
  description: string;
  done: boolean;
  /** Epoch ms, or null for "no date" (the Later group). */
  dueAt: number | null;
  /** Which project it belongs to; null is "No project". */
  projectDir: string | null;
  tags: string[];
  priority: TaskPriority;
  /** Set when a session is started from this task, cleared by hand. Completion
   *  stays an explicit decision — nothing Claude does ever sets `done`. */
  inProgress: boolean;
  createdAt: number;
  updatedAt: number;
  /** Ids of sessions started from, or linked to, this task. */
  sessionIds: string[];
}

// --- App settings (theme selection + custom themes) ---

export interface AppSettings {
  /** Id of the active theme — a built-in preset or a custom theme. */
  selectedThemeId: string;
  /** Custom themes as raw JSON; validated by sanitizeCustomThemes on load. */
  customThemes: unknown[];
  /** Show the Transcript button in the session tab strip, which opens the
   *  right side on its Transcript tab. The tab itself is always there. */
  showMarkdownToggle: boolean;
  /** A session seen for the first time shows its right side open; off, it
   *  starts folded to the window edge. Each session then remembers its own. */
  rightSideOpen: boolean;
  /** Hovering the folded right edge shows the right side over the terminal;
   *  off, only a click on the edge does. */
  rightSideHover: boolean;
  /** Fire a desktop notification when an unfocused session needs input or finishes. */
  notificationsEnabled: boolean;
  /** Minutes an idle, off-screen Claude session may stay running before it's
   *  auto-slept (its process killed, respawned via --resume on next view).
   *  0 disables auto-sleep entirely. */
  autoSleepMinutes: number;
  /** Agents are told about the app and may use it through `tmt` — see
   *  lib/agent-cli.ts. Off: not told, and every request is refused. */
  agentControl: boolean;
  /** How often the sidebar re-reads token usage from disk, in seconds. */
  usageRefreshSeconds: number;
  /** Hide the session list's secondary line (project, activity, elapsed),
   *  leaving one name per row. For someone who knows their sessions by name. */
  compactList: boolean;
  /** Where a newly opened session tab lands: the left edge (newest first) or
   *  right after the current tab, as most terminals do. */
  newTabPosition: NewTabPosition;
  /** File and folder paths in terminals and transcripts link to a hover card.
   *  On by default: it reads only the local disk. */
  pathLinksEnabled: boolean;
  /** The Jira integration's switch. Off keeps the fields below but links and
   *  asks nothing. */
  jiraEnabled: boolean;
  /** Jira base URL, e.g. https://jira.example.com. Empty turns issue links off. */
  jiraBaseUrl: string;
  /** Project keys that count as issue keys (PROJ, HELP…). Empty means any
   *  `ABC-123`-shaped word — noisier, since UTF-8 and SHA-256 look the same. */
  jiraProjectKeys: string[];
  /** Name of the environment variable holding a Jira personal access token,
   *  looked up in the app's environment and then in ~/.claude/settings.json's
   *  `env` block. Empty means links only, no issue details. */
  jiraTokenVar: string;
  /** Project key → the prompt pasted into a session started from one of its
   *  issues, with `{key}`, `{summary}`, `{url}` filled in. A missing or empty
   *  entry pastes the ticket itself. */
  jiraPromptTemplates?: Record<string, string>;
  /** Project directories pinned to the project rail, in the user's order. */
  pinnedProjects?: string[];
  /** Show the recap section in the tab strip, left of Split. Off: no section,
   *  no model calls. */
  recapEnabled: boolean;
  /** Use the summary Claude Code writes into the transcript when you come
   *  back. Free: nothing is called. */
  recapUseAwaySummary: boolean;
  /** A turn that ended with background shells or agents still running shows
   *  as "watching", not idle, and `tmt wait` waits for them. */
  watchingStatus: boolean;
  /** A turn stopped by a rate or usage limit shows as "limited", not as
   *  needing you. */
  limitedStatus: boolean;
  /** When to write our own recap, when a turn ends. */
  recapOwn: RecapOwn;
  /** How much our recap says. */
  recapDetail: RecapDetail;
  /** Model that writes our recap: 'sonnet', 'haiku' or the id of one of the user's own
   *  Qwen models. */
  recapModel: string;
  /** The language recaps are written in, e.g. 'Russian'; '' for the one you
   *  write in. */
  recapLanguage: string;
  /** Split a session into the separate questions asked in it, each open or
   *  done. */
  recapTopics: boolean;
  /** Models agents may call through `tmt ask`, and on what terms. See
   *  docs/features/providers.md. */
  providers: ProvidersSettings;
}

/** One question or thread a session took up — see src-tauri/src/recap.rs. */
export interface RecapTopic {
  title: string;
  status: 'open' | 'done';
  fromTurn: number;
  toTurn: number;
}

/** Our own recap of a session, written by the model picked in Settings › Recap.
 *  A short one has `done` and `how`; an explained one `idea` to `options`. */
export interface Recap {
  now: string;
  done: string[];
  how: string;
  /** What the session waits for from you; empty when nothing. */
  yours: string;
  /** What this is about and the bottom line, for someone who is lost. */
  idea: string;
  /** How it works, in order. */
  steps: string[];
  why: string;
  /** What was really run or read, and where to see it ('' when not shown). */
  checked: { fact: string; proof: string }[];
  /** What is inferred or was never tested. */
  unchecked: string[];
  /** Your choices, and what each does and doesn't do. */
  options: { option: string; effect: string }[];
  /** Written as an explained recap. */
  explained: boolean;
  topics: RecapTopic[];
  /** How many turns it covers. */
  turns: number;
  /** The model that wrote it, as a label. */
  model: string;
  at: string;
}

/** The summary Claude Code writes into the transcript itself. */
export interface AwaySummary {
  text: string;
  at: string;
  /** How many prompts came before it. */
  turn: number;
}

export interface SessionRecap {
  recap: Recap | null;
  away: AwaySummary | null;
  /** Turns in the session now. */
  turns: number;
}

/** What happens before an agent calls a model: it asks the person in the chat
 *  ("ask"), the call waits for the person in the app ("app"), or neither ("free"). */
export type ProviderMode = 'ask' | 'app' | 'free';

/** What the app knows of one model in the user's Qwen list. */
export interface ModelPolicy {
  /** Agents may call it with `tmt ask`. */
  agents: boolean;
  /** An OpenRouter provider tag to pin it to (`wafer/mxfp4`); empty for any. */
  provider: string;
  makesImages: boolean;
  /** It can call tools, so it can run a session. */
  tools: boolean;
}

export type ProviderRouting = 'balanced' | 'cheapest' | 'fastest';

export interface ProvidersSettings {
  mode: ProviderMode;
  /** What all agents together may spend in a day, in USD. */
  dailyLimitUsd: number;
  qwenMayCall: boolean;
  /** Which provider serves a model with none pinned: OpenRouter's own
   *  balance, the cheapest or the fastest. Calls and sessions alike. */
  routing: ProviderRouting;
  /** By model id. */
  models: Record<string, ModelPolicy>;
}
