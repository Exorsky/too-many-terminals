import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { BarChart3, PanelLeft, PanelRight, Search } from 'lucide-react';
import CommandPalette from '@/components/CommandPalette';
import FileExplorerPanel, { FilesEdge } from '@/components/FileExplorerPanel';
import HomeScreen from '@/components/HomeScreen';
import PaneFile from '@/components/PaneFile';
import PaneTabs from '@/components/PaneTabs';
import SessionTabs from '@/components/SessionTabs';
import IssueCard from '@/components/IssueCard';
import PathCard from '@/components/PathCard';
import JiraView from '@/components/JiraView';
import DiffView from '@/components/DiffView';
import { refreshGit } from '@/lib/git';
import { jiraOn } from '@/lib/jira';
import UsageMeter from '@/components/UsageMeter';
import PaneDropZones from '@/components/PaneDropZones';
import SessionHistoryPanel from '@/components/SessionHistoryPanel';
import SessionInspector from '@/components/SessionInspector';
import SessionReader from '@/components/SessionReader';
import Seam from '@/components/Seam';
import SessionWorkspace from '@/components/SessionWorkspace';
import SessionsSidebar, { ALL, INBOX, inScope, type NewSessionKind, type RecentEntry } from '@/components/SessionsSidebar';
import ProjectRail, { type ProjectActions } from '@/components/ProjectRail';
import type { SessionActions } from '@/components/SessionMenu';
import ProjectHome from '@/components/ProjectHome';
import SettingsView, { type SettingsCategory } from '@/components/SettingsView';
import TaskInspector from '@/components/TaskInspector';
import TodoView from '@/components/TodoView';
import RecapSection from '@/components/RecapSection';
import SessionControls, { type MarkdownView, type SessionMode, type SplitDirection } from '@/components/SessionControls';
import { disposeTerminal, focusTerminal, terminalCache, trimScrollback, writeToTerminal } from '@/components/terminalCache';
import * as ipc from '@/lib/ipc';
import { isPaneDrag, FILE_MIME, TAB_MIME, VIEW_MIME, type FileDragPayload, type ViewDragPayload } from '@/lib/dnd';
import {
  activeContent, contentKey, findPane, paneRect, panesOf, seamBands, sessionContent,
  visibleSessionIds, type Edge, type Pane, type PaneContent,
} from '@/lib/panes';
import {
  agentOf, bySessionOrder, learnSessionNames, limitedDetail, restoreTab, shellPtyId, toSavedTab, UNNAMED_QWEN, UNNAMED_SESSION,
} from '@/lib/sessions';
import { latestUsage } from '@/lib/usage-store';
import { getSettings, patchSettings, useSettings } from '@/lib/settings-store';
import { forkPrompt, isUnresolvedCopy, recapKey, type ForkMode } from '@/lib/recap';
import { agentNote, answerCli, startRefusal, staysAwake } from '@/lib/agent-cli';
import { addTask, linkSession, loadTasks, updateTask, useTasks } from '@/lib/tasks';
import { activeTabId, askDetail, currentLayout, initialTabsState, sessionModeOf, tabsReducer } from '@/lib/tabs';
import { useDragValue } from '@/lib/use-drag-value';
import { cn, folderName, ICON_BUTTON } from '@/lib/utils';
import { projectHue } from '@/types';
import { confirmAction } from '@/lib/confirm';
import ConfirmDialog from '@/components/ConfirmDialog';
import NewSessionDialog from '@/components/NewSessionDialog';
import Notice, { notice } from '@/components/Notice';
import { ApprovalCard, usd, type Approval, type Decision } from '@/components/ApprovalCard';
import { ended, started, type CallRow } from '@/lib/model-calls';
import type { AgentId, AppView, RecapTopic, SessionHistoryEntry, TabFork, SessionWorktree, ShellOption, Tab, TabStatus, Task } from '@/types';
import { AGENT_LABEL, agentLabel, lastAgent, lastQwenModel, type NewSessionAgent } from '@/lib/agents';

const INITIAL_COLS = 120;
const INITIAL_ROWS = 40;

/** The size to start a pty at. A respawn into a terminal that already exists
 *  (woken from sleep, resumed after exiting) takes that terminal's size: the
 *  ConPTY asks it where the cursor is before starting the program, and an
 *  answer below its own last row (row 45 of a tall window against 40) leaves
 *  it waiting — the session never starts. */
function spawnSize(id: string): { cols: number; rows: number } {
  const term = terminalCache.get(id)?.term;
  return term ? { cols: term.cols, rows: term.rows } : { cols: INITIAL_COLS, rows: INITIAL_ROWS };
}
const SAVE_DEBOUNCE_MS = 300;
// How often we scan for idle background sessions to auto-sleep. The threshold
// itself is user-configurable (settings.autoSleepMinutes; 0 disables).
const SLEEP_CHECK_MS = 60 * 1000;
/** macOS gets the overlay title bar, so the nav row has to clear the native
 *  traffic lights. Read off the user agent rather than the OS plugin: it only
 *  decides a padding, and this way it costs no IPC round trip at first paint. */
const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

const MIN_SIDEBAR = 220;
const MAX_SIDEBAR = 400;

/** Would splitting this pane off what's being dragged leave it with nothing?
 *  Then there is no split to make — the pane would empty and collapse straight
 *  back. Only true when that tab is the pane's *only* tab. */
function splitWouldEmpty(pane: Pane, content: PaneContent | null | undefined): boolean {
  return !!content && pane.contents.length === 1
    && contentKey(pane.contents[0]) === contentKey(content);
}

/** What a drag is carrying, as pane content. Three sources, one shape: a
 *  sidebar row sends a bare session id (meaning its Claude view), a tool tab
 *  sends the session/tool pair, and the file explorer sends a path. */
function readDragContent(dt: DataTransfer): PaneContent | null {
  const view = dt.getData(VIEW_MIME);
  if (view) {
    try {
      const { sessionId, tool } = JSON.parse(view) as ViewDragPayload;
      return { kind: 'session', sessionId, tool };
    } catch {
      return null; // a malformed payload can only come from another app
    }
  }
  const file = dt.getData(FILE_MIME);
  if (file) {
    try {
      const { dir, path } = JSON.parse(file) as FileDragPayload;
      return { kind: 'file', dir, path };
    } catch {
      return null;
    }
  }
  const sessionId = dt.getData(TAB_MIME);
  return sessionId ? sessionContent(sessionId) : null;
}

/** Wraps text in the terminal's bracketed-paste markers, so a multi-line block
 *  lands in Claude Code's prompt as one paste instead of one submitted line per
 *  newline. This is what makes "start a session from a task" hand over the task
 *  *without* pressing Enter for you — see docs/features/todo.md. */
function bracketedPaste(text: string): string {
  return `\x1b[200~${text}\x1b[201~`;
}

/** Qwen Code fires SessionStart while it is still starting up: its input is
 *  enabled only after `config.initialize()` returns, and keys before that are
 *  dropped. Usually ~0.1s later, so wait well past it before pasting.
 *  ponytail: a fixed wait; Qwen has no "input ready" hook to wait on instead. */
const QWEN_INPUT_DELAY_MS = 1500;
/** On Windows, Qwen ignores an Enter that comes within 500ms of a paste
 *  (its `pasteWorkaround`), so the submit waits longer than that. */
const QWEN_ENTER_DELAY_MS = 1000;
/** How long a submitted prompt may take to start a turn before Enter goes again. */
const PROMPT_RETRY_MS = 5000;

/** The task, as the session receives it. Deliberately just the task: a title
 *  line and whatever you wrote, with no invented instructions around it. */
function taskPrompt(task: Task): string {
  return task.description.trim()
    ? `Task: ${task.title}\n\n${task.description.trim()}`
    : `Task: ${task.title}`;
}

/** Past Claude sessions for a set of directories, and when each was last
 *  written. One read answers both of the list's date questions: which sessions
 *  to offer under Recent, and how old each open session is. */
function useSessionHistory(dirs: string[], refreshKey: number) {
  const [entries, setEntries] = useState<{ dir: string; entry: SessionHistoryEntry }[]>([]);
  const key = dirs.join(' ');

  useEffect(() => {
    let alive = true;
    Promise.all(dirs.map((dir) =>
      ipc.listSessions(dir).then((list) => list.map((entry) => ({ dir, entry }))).catch(() => []),
    ))
      .then((lists) => { if (alive) setEntries(lists.flat()); })
      .catch(() => {});
    return () => { alive = false; };
    // `key` stands in for `dirs`, which is a fresh array on some renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshKey]);

  const lastUsed = useMemo(() => {
    const map = new Map<string, number>();
    for (const { entry } of entries) {
      const ms = new Date(entry.lastUsedIso).getTime();
      if (!Number.isNaN(ms)) map.set(entry.sessionId, ms);
    }
    return map;
  }, [entries]);

  return { entries, lastUsed };
}

export default function App() {
  const [state, dispatch] = useReducer(tabsReducer, initialTabsState);
  const [shellOptions, setShellOptions] = useState<ShellOption[]>([]);
  const [projects, setProjects] = useState<string[]>([]);
  // Session id → name, accumulated from every session that ever carried a real
  // name and persisted with the workspace. Outlives the session, which is the
  // point: a closed one keeps its name in History, and resuming it gets that
  // name back instead of a fresh one cut from the transcript.
  const [sessionNames, setSessionNames] = useState<Record<string, string>>({});
  const [homeDir, setHomeDir] = useState<string | null>(null);
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const settings = useSettings();
  const tasks = useTasks();

  // --- navigation ---------------------------------------------------------
  const [view, setView] = useState<AppView>('sessions');
  const [showSettings, setShowSettings] = useState(false);
  /** Which Settings page opens next: the usage panel's link goes straight to Providers. */
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory | undefined>(undefined);
  const [showArchive, setShowArchive] = useState(false);
  const [readerTarget, setReaderTarget] = useState<{ projectDir: string; entry: SessionHistoryEntry } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  /** A Jira issue the New session dialog should open on, from an issue card. */
  const [newIssue, setNewIssue] = useState<{ key: string; summary: string } | null>(null);
  // Which project the sidebar is inside (ALL, INBOX or a directory), and
  // whether the main area is showing that project's page instead of a session.
  const [scopeRaw, setScopeRaw] = useState<string>(ALL);
  const [projectHome, setProjectHome] = useState(false);
  const newOpenRef = useRef(newOpen);
  newOpenRef.current = newOpen;
  // ⌘N inside a project starts there; read through a ref by the key handler.
  const newDefaultDirRef = useRef<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(268);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  // Three states, not two. `peek` lays the explorer over the grid instead of
  // beside it, which is the whole point: docking it is a layout change, so
  // every open and close resizes every terminal on screen. An overlay costs
  // none of that — and peeking is what you do to grab one file and go.
  const [filesMode, setFilesMode] = useState<'hidden' | 'peek' | 'pinned'>('hidden');
  const [filesWidth, setFilesWidth] = useState(260);
  const filesPanelRef = useRef<HTMLDivElement>(null);
  const filesPinned = filesMode === 'pinned';
  const [focusMode, setFocusMode] = useState(false);
  // The logbook (HomeScreen's usage dashboard) as a tab of its own, opened from
  // the usage meter. Not a session, so it lives here rather than in the tabs
  // reducer: `logbookOpen` keeps it on the strip, `onLogbook` puts it on screen.
  const [logbookOpen, setLogbookOpen] = useState(false);
  const [onLogbook, setOnLogbook] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [historyKey, setHistoryKey] = useState(0);

  // --- per-session view state ---------------------------------------------
  // Which tool is showing is a property of the *pane*, not of the session —
  // that is what lets one pane show Claude while another shows the same
  // session's shell. It lives in `state.layout`.
  const [mdTabs, setMdTabs] = useState<Map<string, SessionMode>>(new Map());
  const setSessionMode = (tabId: string, mode: SessionMode) => setMdTabs((prev) => {
    const next = new Map(prev);
    if (mode === 'terminal') next.delete(tabId);
    else next.set(tabId, mode);
    return next;
  });
  /** The turn a recap's topic asked the transcript to show. */
  const [goTo, setGoTo] = useState<{ tabId: string; turn: number } | null>(null);
  /** The column right of the session, where its Recap panel goes. */
  const [recapSlot, setRecapSlot] = useState<HTMLElement | null>(null);
  const [mdView, setMdView] = useState<MarkdownView>('rendered');
  const [splitDirection, setSplitDirection] = useState<SplitDirection>('right');

  useEffect(() => {
    ipc.listShells().then(setShellOptions).catch(() => {});
    ipc.homeDir().then(setHomeDir).catch(() => {});
    void loadTasks();
  }, []);

  const currentTabId = onLogbook ? null : activeTabId(state);
  const layout = currentLayout(state);
  const newTabPositionRef = useRef(settings.newTabPosition);
  newTabPositionRef.current = settings.newTabPosition;
  const activeTab = state.tabs.find((t) => t.id === currentTabId) ?? null;
  // Forks of the active session's recap: a topic already taken to a session
  // links to it in the Recap panel instead of offering Fork again.
  const activeRecapId = activeTab ? recapKey(activeTab)?.sessionId : null;
  const recapForks = activeRecapId ? state.tabs.filter((t) => t.fork?.from === activeRecapId) : [];
  const overlaysUp = showSettings || showArchive || readerTarget !== null;
  const onSessions = view === 'sessions' && !overlaysUp;
  const jiraActive = jiraOn(settings);
  // Jira switched off while My issues is up: back to the sessions.
  useEffect(() => { if (view === 'jira' && !jiraActive) setView('sessions'); }, [view, jiraActive]);
  /** The panes are on screen: Sessions, and not covered by the logbook tab. */
  const onGrid = onSessions && !onLogbook;

  // Every directory that might hold a transcript we care about: the open
  // projects, plus each session's own cwd (which is how a scratch session's
  // history is found — its directory is its own).
  const historyDirs = useMemo(() => {
    const dirs = new Set(projects);
    for (const tab of state.tabs) if (tab.kind === 'claude') dirs.add(tab.cwd);
    return [...dirs];
  }, [projects, state.tabs]);
  const { lastUsed } = useSessionHistory(historyDirs, historyKey);
  const lastUsedRef = useRef(lastUsed);
  lastUsedRef.current = lastUsed;

  /** Open sessions per project, for the New session dialog's counts. */
  const projectCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of state.tabs) {
      if (t.kind !== 'file' && !t.archived && t.projectDir) counts.set(t.projectDir, (counts.get(t.projectDir) ?? 0) + 1);
    }
    return counts;
  }, [state.tabs]);

  // --- pty lifecycle (unchanged from before the redesign) -----------------

  const sleepingRef = useRef<Set<string>>(new Set());
  const idleSinceRef = useRef<Map<string, number>>(new Map());
  const spawnedRef = useRef<Set<string>>(new Set());
  /** Text queued for a session that isn't live yet — flushed by the status
   *  listener once Claude Code's SessionStart hook says it's up. */
  const pendingPromptRef = useRef<Map<string, string>>(new Map());
  /** Sessions whose queued prompt is also submitted — ones opened by
   *  `tmt start`, where an agent handed over a task (docs/features/qwen.md). */
  const submitPromptRef = useRef<Set<string>>(new Set());
  /** Sessions that started working since their queued prompt was submitted. */
  const tookPromptRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const unlisten = ipc.onPtyExit((tabId) => {
      // A kill we issued for sleep — swallow it; the session lives on dormant.
      if (sleepingRef.current.delete(tabId)) return;
      // A session's shell tool exiting is not the session exiting.
      if (tabId.includes('::shell')) { spawnedRef.current.delete(tabId); return; }
      dispatch({ type: 'exited', tabId });
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [dispatch]);

  useEffect(() => {
    const unlisten = ipc.onClaudeSessionResolved((tabId, sessionId) => {
      dispatch({ type: 'sessionResolved', tabId, sessionId });
      // A brand-new transcript means Recent and the age column are stale.
      setHistoryKey((k) => k + 1);
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [dispatch]);

  const tabsRef = useRef(state.tabs);
  tabsRef.current = state.tabs;
  const notificationsRef = useRef(settings.notificationsEnabled);
  notificationsRef.current = settings.notificationsEnabled;
  const autoSleepMsRef = useRef(0);
  autoSleepMsRef.current = settings.autoSleepMinutes * 60 * 1000;
  const prevStatusRef = useRef<Map<string, TabStatus>>(new Map());
  /** `tmt ask` calls waiting for the person, by session; and the models each
   *  session was allowed for the rest of its life ("Allow … for this session"). */
  const [approvals, setApprovals] = useState<Map<string, Approval>>(new Map());
  const allowedRef = useRef<Map<string, Set<string>>>(new Map());
  const approvalsRef = useRef<Map<string, Approval>>(new Map());
  /** `tmt ask` calls under way and recent, for the sidebar's rows. */
  const [modelCalls, setModelCalls] = useState<CallRow[]>([]);
  useEffect(() => {
    const a = ipc.onProviderCallStart((s) => setModelCalls((rows) => started(rows, s)));
    const b = ipc.onProviderCall((c) => setModelCalls((rows) => ended(rows, c)));
    // Today's calls from the log, so a restart doesn't hide what was spent.
    const today = new Date().toDateString();
    ipc.providerCalls(null).then(({ calls }) => setModelCalls((rows) => [...calls].reverse()
      .filter((c) => new Date(c.at).toDateString() === today && !rows.some((r) => r.id && r.id === c.id))
      .reduce((acc, c) => ended(acc, c, Date.parse(c.at)), rows))).catch(() => {});
    return () => { a.then((fn) => fn()); b.then((fn) => fn()); };
  }, []);
  /** The session on screen right now, as a set of one — read by the
   *  notification guard and the auto-sleep sweep, both of which run off a
   *  timer and so need the live value rather than a render-time closure. */
  const visibleTabIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (settings.notificationsEnabled) void ipc.ensureNotificationPermission();
  }, [settings.notificationsEnabled]);

  /** Notify on a real transition — Claude asking for input, or finishing a run
   *  — unless you're already looking right at that session. Skips the first
   *  status of a session so restoring a workspace doesn't fire a burst. */
  const maybeNotify = useCallback((tabId: string, prev: TabStatus | undefined, status: TabStatus, detail?: string) => {
    // A first status that asks is a folder to trust: it comes from a session
    // just started, never from a restored one.
    if (!notificationsRef.current || (prev === undefined && status !== 'requires_response')) return;
    if (document.hasFocus() && visibleTabIdsRef.current.has(tabId)) return;
    const tab = tabsRef.current.find((t) => t.id === tabId);
    // A session on another model says which: the notification is read away
    // from the app, where the row's agent tag can't be seen.
    const name = tab?.agent === 'qwen' ? `${agentLabel(tab)} · ${tab.name}` : tab?.name ?? 'Claude';
    if (status === 'requires_response') {
      // Same words the row shows, so you can decide from the notification.
      const asking = askDetail(detail, tab?.status === 'working' ? tab.statusDetail : undefined);
      void ipc.notify(name, asking ?? 'Needs your input');
    }
    // Finished means the work is done: at the turn's end, or when the last
    // background task ends after it (`watching`).
    else if (status === 'idle' && (prev === 'working' || prev === 'watching')) void ipc.notify(name, 'Finished');
    else if (status === 'limited') void ipc.notify(name, limitedDetail(detail, latestUsage(), Date.now()) ?? 'Usage limit reached');
  }, []);

  useEffect(() => {
    const unlisten = ipc.onTabStatus((tabId, status, detail) => {
      const prev = prevStatusRef.current.get(tabId);
      prevStatusRef.current.set(tabId, status);
      if (status === 'working') tookPromptRef.current.add(tabId);
      dispatch({ type: 'status', tabId, status, detail });
      maybeNotify(tabId, prev, status, detail);
      // A run just ended: whatever it changed is on disk now, so the branch
      // and the dirty marks for that folder are worth asking for again.
      if (prev === 'working' && status !== 'working') {
        const cwd = tabsRef.current.find((t) => t.id === tabId)?.cwd;
        if (cwd) void refreshGit(cwd, true);
      }
      // The agent is up and listening: hand over anything queued for it. Not
      // while it asks whether to trust the folder: the prompt's Enter would
      // answer that, and the answer picked there is "No, exit".
      const pending = status === 'requires_response' ? undefined : pendingPromptRef.current.get(tabId);
      if (pending !== undefined) {
        pendingPromptRef.current.delete(tabId);
        const submit = submitPromptRef.current.delete(tabId);
        const qwen = tabsRef.current.find((t) => t.id === tabId)?.agent === 'qwen';
        const deliver = () => {
          ipc.writeToPty(tabId, bracketedPaste(pending));
          // Enter as its own keystroke, a beat after the paste: a TUI that's
          // still reading the paste would take it as a newline inside it.
          if (!submit) return;
          setTimeout(() => {
            tookPromptRef.current.delete(tabId);
            ipc.writeToPty(tabId, '\r');
            // Still not working a while later: the Enter was dropped (an agent
            // that turned input on later than it said it was ready). Once
            // more — on an empty prompt, Enter does nothing.
            setTimeout(() => {
              if (!tookPromptRef.current.has(tabId)) ipc.writeToPty(tabId, '\r');
            }, PROMPT_RETRY_MS);
          }, qwen ? QWEN_ENTER_DELAY_MS : 400);
        };
        if (qwen) setTimeout(deliver, QWEN_INPUT_DELAY_MS);
        else deliver();
      }
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [maybeNotify, dispatch]);

  useEffect(() => {
    const unlisten = ipc.onTabWrite((tabId) => dispatch({ type: 'write', tabId }));
    return () => { unlisten.then((fn) => fn()); };
  }, [dispatch]);

  useEffect(() => {
    const unlisten = ipc.onTabNamed((tabId, name) => dispatch({ type: 'autoName', tabId, name }));
    return () => { unlisten.then((fn) => fn()); };
  }, [dispatch]);

  /** Spawns the pty for an existing session (idempotent). Used both for freshly
   *  created sessions and to lazily wake a dormant, restored one on first view. */
  const startPty = useCallback((tab: Tab) => {
    if (spawnedRef.current.has(tab.id)) return;
    spawnedRef.current.add(tab.id);
    ipc.spawnPty({
      tabId: tab.id,
      kind: tab.kind === 'claude' ? 'claude' : tab.shellId!,
      cwd: tab.cwd,
      resumeSessionId: tab.resumeSessionId,
      forkSession: isUnresolvedCopy(tab),
      ...spawnSize(tab.id),
      onData: (data) => writeToTerminal(tab.id, data),
      agent: tab.agent,
      model: tab.model,
      envDir: tab.worktree ? tab.projectDir : null,
      // An agent's worker, not a fork you made.
      worker: !!tab.parentId && !tab.fork,
    }).catch(() => {
      // Not spawned after all: showing it again may try again.
      spawnedRef.current.delete(tab.id);
      dispatch({ type: 'exited', tabId: tab.id });
    });
  }, [dispatch]);

  /** Spawns a session's shell tool: a second pty in the same directory, with
   *  no session record of its own. Idempotent via the same `spawnedRef`. */
  const startShell = useCallback((tab: Tab, n?: number) => {
    const id = shellPtyId(tab.id, n);
    if (spawnedRef.current.has(id)) return;
    const shell = shellOptions[0];
    if (!shell) return;
    spawnedRef.current.add(id);
    ipc.spawnPty({
      tabId: id,
      kind: shell.id,
      cwd: tab.cwd,
      ...spawnSize(id),
      onData: (data) => writeToTerminal(id, data),
    }).catch(() => { spawnedRef.current.delete(id); });
  }, [shellOptions]);

  const sleepTab = useCallback((tabId: string) => {
    sleepingRef.current.add(tabId);
    spawnedRef.current.delete(tabId);
    idleSinceRef.current.delete(tabId);
    dispatch({ type: 'sleep', tabId });
    ipc.killPty(tabId);
  }, [dispatch]);

  /** Sleep a session that's off screen — auto-sleep, or Sleep from its menu:
   *  its terminal keeps only its last screen. Left alone: one that's on
   *  screen (being shown would wake it straight back up), and one nobody has
   *  written to yet — there's no transcript for `--resume` to bring back. */
  const sleepOffScreen = useCallback(async (tabId: string) => {
    if (visibleTabIdsRef.current.has(tabId)) return;
    if (!(await ipc.hasTranscript(tabId).catch(() => true))) return;
    if (visibleTabIdsRef.current.has(tabId)) return; // shown while we asked
    sleepTab(tabId);
    trimScrollback(tabId);
  }, [sleepTab]);

  /** Opens a session: adds it, selects it, leaves every overlay. `prompt`, if
   *  given, is handed to Claude once its hooks report the session is up. */
  const spawnSessionAt = useCallback(
    (
      atCwd: string,
      kind: 'claude' | 'shell',
      shellId: string | null,
      name: string,
      opts: {
        projectDir?: string | null; resumeSessionId?: string | null; prompt?: string;
        agent?: AgentId; model?: string; worktree?: SessionWorktree;
        /** Submit `prompt` too, rather than leaving it in the input. */
        submit?: boolean;
        /** Open it without switching to it — an agent opened it, not you. */
        background?: boolean;
        /** The session whose agent opened this one. */
        parentId?: string;
        /** A fork of a recap topic; `copy` starts it as a copy of
         *  `resumeSessionId` under a new id. */
        fork?: TabFork;
      } = {},
    ): Tab => {
      const tab: Tab = {
        id: crypto.randomUUID(),
        kind,
        name,
        shellId,
        cwd: atCwd,
        projectDir: opts.projectDir ?? null,
        resumeSessionId: opts.resumeSessionId ?? null,
        exited: false,
        status: 'new',
        createdAt: Date.now(),
        ...(opts.agent === 'qwen' ? { agent: 'qwen' as const, model: opts.model } : {}),
        ...(opts.worktree ? { worktree: opts.worktree } : {}),
        ...(opts.parentId ? { parentId: opts.parentId } : {}),
        ...(opts.fork ? { fork: opts.fork } : {}),
      };
      if (opts.prompt) pendingPromptRef.current.set(tab.id, opts.prompt);
      if (opts.prompt && opts.submit) submitPromptRef.current.add(tab.id);
      dispatch(opts.background ? { type: 'add', tab, select: false } : { type: 'add', tab, at: newTabPositionRef.current });
      // Where the repo stood when this session began — "This session" in the
      // Changes panel is everything after it. Outside a repo: nothing.
      void Promise.resolve().then(() => ipc.gitHead(atCwd)).then((oid) => { if (oid) dispatch({ type: 'gitStart', tabId: tab.id, oid }); }).catch(() => {});
      if (opts.background) {
        startPty(tab);
        return tab;
      }
      setView('sessions');
      setShowSettings(false);
      setShowArchive(false);
      setReaderTarget(null);
      setProjectHome(false);
      setOnLogbook(false);
      startPty(tab);
      return tab;
    },
    [startPty, dispatch],
  );

  /** Starts a session, optionally with its shell already beside it.
   *
   *  `dir` null means a scratch session: a working directory is made for this
   *  session alone, and it lands in the Inbox because it isn't filed anywhere
   *  — which is a state, not a placeholder. ⌘N is this with both defaults, so
   *  the common case stays one keystroke with no modal and no folder picker.
   *  See docs/features/scratch-sessions.md. */
  const newSession = useCallback(async (
    dir: string | null, kind: NewSessionKind = 'claude', name = '', prompt?: string,
    agentOpts: NewSessionAgent = { agent: lastAgent(), model: lastQwenModel() ?? undefined },
    /** `note` goes before the prompt, but not into a branch named from it. */
    extra: { submit?: boolean; background?: boolean; parentId?: string; note?: string } = {},
  ): Promise<Tab | undefined> => {
    // "Own branch": the session runs in a worktree of the project on a branch
    // of its own, filed under the project all the same — see docs/features/qwen.md.
    let worktree: SessionWorktree | undefined;
    if (agentOpts.worktree && dir && kind !== 'shell') {
      try {
        // The branch is named from the session's name, else from its task.
        worktree = await ipc.createWorktree(dir, name || prompt?.slice(0, 60) || 'session');
      } catch (e) {
        if (extra.background) throw e;
        void confirmAction({ title: 'Couldn’t make a worktree', body: String(e), confirmLabel: 'OK' });
        return;
      }
    }
    const cwd = worktree?.path ?? dir ?? await ipc.createScratchDir(crypto.randomUUID().slice(0, 8)).catch(() => null);
    if (!cwd) return;

    if (kind === 'shell') {
      const shell = shellOptions[0];
      if (!shell) return;
      return spawnSessionAt(cwd, 'shell', shell.id, name || shell.label, { projectDir: dir });
    }

    // A name given up front sticks: the auto-namer only names unnamed sessions.
    const tab = spawnSessionAt(cwd, 'claude', null, name || (agentOpts.agent === 'qwen' ? UNNAMED_QWEN : UNNAMED_SESSION), {
      projectDir: dir, prompt: prompt && `${extra.note ?? ''}${prompt}`, agent: agentOpts.agent, model: agentOpts.model, worktree, ...extra,
    });
    // "Claude + Shell" is the layout decided up front: the second pane is put
    // there now rather than being something you go and add afterwards.
    // SessionWorkspace spawns the shell's pty as soon as its pane mounts.
    if (kind === 'both') dispatch({ type: 'splitShell', edge: 'right' });
    return tab;
  }, [spawnSessionAt, shellOptions, dispatch]);

  // `tmt start` from an agent in a session: open the session it asks for
  // beside its own (same project), in the background, and submit the task.
  // The new session is a row like any other — you watch it, answer it, stop
  // it. See docs/features/qwen.md.
  // Requests come in bursts, faster than a render: what was opened but isn't in
  // `tabsRef` yet, and what is still being opened (a worktree takes seconds),
  // count towards the limit too.
  const startingRef = useRef(new Map<string, number>());
  const openedRef = useRef<Tab[]>([]);
  useEffect(() => {
    const unlisten = ipc.onCliStart(async (req) => {
      const reply = (r: Record<string, unknown>) => ipc.cliReply(req.requestId, r);
      const parent = tabsRef.current.find((t) => t.id === req.parentTabId);
      if (!parent) return reply({ error: 'the calling session isn’t open in the app' });
      const dir = parent.projectDir;
      if (req.branch && !dir) return reply({ error: '--branch needs a project, and this session is in the Inbox' });
      const starting = startingRef.current;
      openedRef.current = openedRef.current.filter((o) => !tabsRef.current.some((t) => t.id === o.id));
      const refused = startRefusal(parent, [...tabsRef.current, ...openedRef.current], starting.get(parent.id) ?? 0);
      if (refused) return reply({ error: refused });
      starting.set(parent.id, (starting.get(parent.id) ?? 0) + 1);
      try {
        const tab = await newSession(dir, 'claude', req.name ?? '', req.prompt,
          { agent: req.agent, model: req.model ?? undefined, worktree: req.branch },
          { submit: true, background: true, parentId: parent.id, note: agentNote(parent) });
        if (!tab) return reply({ error: 'couldn’t open the session' });
        openedRef.current.push(tab);
        return reply({ session: tab.id, agent: req.agent, branch: tab.worktree?.branch ?? null, cwd: tab.cwd });
      } catch (e) {
        return reply({ error: String(e) });
      } finally {
        starting.set(parent.id, (starting.get(parent.id) ?? 1) - 1);
      }
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [newSession]);

  /** The person's answer to a waiting call. The session goes back to working:
   *  its agent is still inside the `tmt ask` it ran. */
  const decide = useCallback((a: Approval, d: Decision) => {
    if (d === 'session') {
      const set = allowedRef.current.get(a.tabId) ?? new Set<string>();
      allowedRef.current.set(a.tabId, set.add(a.model));
    }
    void ipc.cliReply(a.requestId, d === 'deny' ? { allowed: false } : { allowed: true });
    approvalsRef.current.delete(a.tabId);
    setApprovals((m) => { const n = new Map(m); n.delete(a.tabId); return n; });
    prevStatusRef.current.set(a.tabId, 'working');
    dispatch({ type: 'status', tabId: a.tabId, status: 'working', detail: `Calling ${a.name}` });
  }, [dispatch]);

  // `tmt list`, `tmt todo`, `tmt recap`…: what an agent may see and change.
  useEffect(() => {
    const unlisten = ipc.onCliRequest(async (req) => {
      if (req.op === 'approve') {
        const a = { ...(req.data as Omit<Approval, 'requestId' | 'tabId'>), requestId: req.requestId, tabId: req.tabId };
        if (allowedRef.current.get(req.tabId)?.has(a.model)) return void ipc.cliReply(req.requestId, { allowed: true });
        // One card per session: a second call meanwhile would hide the first.
        if (approvalsRef.current.has(req.tabId)) {
          return void ipc.cliReply(req.requestId, { allowed: false, error: 'another call from this session is waiting for the person; one at a time' });
        }
        approvalsRef.current.set(req.tabId, a);
        setApprovals((m) => new Map(m).set(req.tabId, a));
        // The row asks like a permission prompt does, and so does the notification.
        const detail = a.kind === 'session' ? `Wants a session on ${a.name}` : `Wants ${a.name} · ≈${usd(a.estimate)}`;
        const prev = prevStatusRef.current.get(req.tabId);
        prevStatusRef.current.set(req.tabId, 'requires_response');
        dispatch({ type: 'status', tabId: req.tabId, status: 'requires_response', detail });
        maybeNotify(req.tabId, prev ?? 'working', 'requires_response', detail);
        // The backend gives up after 10 minutes; the card goes with it.
        setTimeout(() => setApprovals((m) => {
          if (m.get(req.tabId)?.requestId !== req.requestId) return m;
          approvalsRef.current.delete(req.tabId);
          const n = new Map(m); n.delete(req.tabId); return n;
        }), 10 * 60_000);
        return;
      }
      // Before the To-Dos are read, an added one would be lost to the load.
      await loadTasks();
      void ipc.cliReply(req.requestId, answerCli(req, tabsRef.current, lastUsedRef.current));
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [dispatch, maybeNotify]);

  // Restore the previous workspace once on startup. Restored sessions are
  // added *dormant* — no pty until one is first shown.
  useEffect(() => {
    let cancelled = false;
    ipc.loadWorkspace().then((ws) => {
      if (cancelled) return;
      setSidebarOpen(!ws.collapsed);
      setProjects(ws.projects);
      setSessionNames(ws.sessionNames ?? {});
      for (const saved of ws.tabs) {
        dispatch({ type: 'add', tab: restoreTab(saved), select: false });
      }
    }).catch(() => {}).finally(() => {
      if (!cancelled) setWorkspaceLoaded(true);
    });
    return () => { cancelled = true; };
    // Runs once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setSessionNames((prev) => learnSessionNames(prev, state.tabs));
  }, [state.tabs]);

  // Persist the workspace (debounced) once the initial load has finished —
  // otherwise this would overwrite the saved state with the empty pre-load one.
  useEffect(() => {
    if (!workspaceLoaded) return;
    const timer = setTimeout(() => {
      const tabs = state.tabs.filter((t) => !t.exited && t.kind !== 'file').map(toSavedTab);
      ipc.saveWorkspace({ projects, collapsed: !sidebarOpen, tabs, sessionNames }).catch(() => {});
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [workspaceLoaded, state.tabs, projects, sidebarOpen, sessionNames]);

  // --- projects -----------------------------------------------------------

  const handleAddProject = useCallback(() => {
    ipc.pickFolder(projects[projects.length - 1] ?? homeDir).then((picked) => {
      if (picked) setProjects((prev) => (prev.includes(picked) ? prev : [...prev, picked]));
    }).catch(() => {});
  }, [projects, homeDir]);

  /** Removing a project unfiles its sessions rather than killing them. The
   *  sessions are still running and their transcripts still exist; closing the
   *  folder is a statement about the *sidebar*, not about the work. They land
   *  in the Inbox, where anything unfiled lives. */
  const handleRemoveProject = useCallback(async (dir: string) => {
    const owned = state.tabs.filter((t) => t.projectDir === dir && t.kind !== 'file').length;
    const ok = await confirmAction({
      title: `Remove ${folderName(dir)}?`,
      body: owned
        ? `Its ${owned} session${owned === 1 ? '' : 's'} move to the Inbox and keep running. The folder on disk is not touched.`
        : 'The folder on disk is not touched.',
      confirmLabel: 'Remove project',
    });
    if (!ok) return;
    for (const tab of state.tabs) {
      if (tab.projectDir === dir) dispatch({ type: 'setProject', tabId: tab.id, projectDir: null });
    }
    setProjects((prev) => prev.filter((p) => p !== dir));
    ipc.uninstallHooks(dir).catch(() => {});
  }, [state.tabs, dispatch]);

  // --- session actions ----------------------------------------------------

  const handleSelect = useCallback((tabId: string) => {
    setView('sessions');
    setShowSettings(false);
    setShowArchive(false);
    setReaderTarget(null);
    setProjectHome(false);
    setOnLogbook(false);
    // An agent session whose process has ended (killed with the app, `/exit`,
    // a crash) shows only its last words — "resume with claude --resume …".
    // Opening it resumes it in place instead, as History does: back to
    // dormant, so being shown respawns `--resume`.
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (tab?.exited && tab.kind === 'claude' && tab.resumeSessionId) {
      spawnedRef.current.delete(tabId);
      dispatch({ type: 'sleep', tabId });
    }
    dispatch({ type: 'select', tabId, at: newTabPositionRef.current });
  }, [dispatch]);

  // A removed project can't stay the scope, or the sidebar would show an
  // empty project that no longer exists.
  const scope = scopeRaw === ALL || scopeRaw === INBOX || projects.includes(scopeRaw) ? scopeRaw : ALL;
  const scopeDir = scope === ALL || scope === INBOX ? null : scope;
  newDefaultDirRef.current = scopeDir;

  /** Going into a project shows its page unless one of its sessions is
   *  already what's on screen — a terminal from another project under a
   *  sidebar that says this one would be the confusion P3 exists to remove. */
  const handleScopeChange = useCallback((next: string) => {
    setScopeRaw(next);
    const current = state.tabs.find((t) => t.id === activeTabId(state));
    setProjectHome(next !== ALL && !(current && inScope(current, next)));
    setShowSettings(false); setShowArchive(false); setReaderTarget(null); setView('sessions');
  }, [state]);

  /** Kill every shell a session has open — its own and each split's. */
  const killShells = useCallback((tabId: string) => {
    for (const id of [...spawnedRef.current]) {
      if (!id.startsWith(`${tabId}::shell`)) continue;
      ipc.killPty(id);
      disposeTerminal(id);
      spawnedRef.current.delete(id);
    }
  }, []);

  /** Removes a closed session's worktree and branch. Only on close: an
   *  archived session is still resumable, and resuming needs its folder. */
  const dropWorktree = useCallback(async (repo: string, wt: SessionWorktree) => {
    // ponytail: a fixed wait for the killed process tree to let go of its
    // files (Windows won't delete a folder a process has open); poll the pid
    // instead if 1s ever proves too short.
    await new Promise((r) => setTimeout(r, 1000));
    try {
      if (await ipc.removeWorktree(repo, wt, false) === 'removed') return;
      const drop = await confirmAction({
        title: `Delete branch ${wt.branch}?`,
        body: `It has work that isn't on any other branch. Keep it to merge later — the worktree stays at ${wt.path}.`,
        confirmLabel: 'Delete branch',
      });
      if (drop) await ipc.removeWorktree(repo, wt, true);
    } catch (e) {
      void confirmAction({ title: 'Couldn’t remove the worktree', body: `${wt.path}: ${String(e)}`, confirmLabel: 'OK' });
    }
  }, []);

  // Every way of closing a session from the UI comes through here, so this is
  // the one place it asks.
  const handleClose = useCallback(async (tabId: string) => {
    const tab = state.tabs.find((t) => t.id === tabId);
    const ok = await confirmAction({
      title: `Close ${tab ? `"${tab.name}"` : 'this session'}?`,
      body: tab?.kind === 'claude'
        ? `Stops ${AGENT_LABEL[agentOf(tab)]} and takes it out of the sidebar. The conversation stays in History and can be resumed.${
          tab.worktree ? ` Its worktree (${tab.worktree.branch}) is removed too, unless it holds work — then you're asked.` : ''}`
        : 'Stops the shell and takes it out of the sidebar.',
      confirmLabel: 'Close session',
    });
    if (!ok) return;
    ipc.killPty(tabId);
    disposeTerminal(tabId);
    spawnedRef.current.delete(tabId);
    pendingPromptRef.current.delete(tabId);
    submitPromptRef.current.delete(tabId);
    killShells(tabId);
    setMdTabs((prev) => {
      if (!prev.has(tabId)) return prev;
      const next = new Map(prev);
      next.delete(tabId);
      return next;
    });
    dispatch({ type: 'close', tabId });
    if (tab?.worktree && tab.projectDir) void dropWorktree(tab.projectDir, tab.worktree);
  }, [dispatch, state.tabs, killShells, dropWorktree]);

  /** Archiving frees the process and takes the session out of the list. It
   *  keeps its transcript, its name and its place in the workspace file, so
   *  unarchiving resumes exactly where it stopped. */
  const handleArchive = useCallback((tabId: string, archived: boolean) => {
    if (archived) {
      sleepingRef.current.add(tabId);
      spawnedRef.current.delete(tabId);
      ipc.killPty(tabId);
      killShells(tabId);
    }
    dispatch({ type: 'archive', tabId, archived });
  }, [dispatch, killShells]);

  const handleOpenInVscode = useCallback((tabId: string) => {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab?.resumeSessionId) return;
    sleepTab(tabId);
    ipc.openInVscode(tab.cwd, tab.resumeSessionId);
  }, [state.tabs, sleepTab]);

  const handleResumeRecent = useCallback((r: RecentEntry) => {
    setReaderTarget(null);
    // Already in the workspace (asleep, archived or live): open that one. A
    // second tab would be a duplicate row and a second `claude --resume`
    // writing the same transcript.
    const existing = state.tabs.find((t) => t.kind === 'claude' && t.resumeSessionId === r.entry.sessionId);
    if (existing) {
      if (existing.archived) dispatch({ type: 'archive', tabId: existing.id, archived: false });
      // Exited (e.g. `/exit`): back to dormant, so showing it respawns
      // `--resume` in place. Not `sleepTab` — that waits for an exit event a
      // dead process never sends, and would swallow the next real one.
      if (existing.exited) {
        spawnedRef.current.delete(existing.id);
        dispatch({ type: 'sleep', tabId: existing.id });
      }
      handleSelect(existing.id);
      return;
    }
    // A resumed session is filed where its directory says it belongs: under
    // that project if the folder is open, else the Inbox.
    spawnSessionAt(r.dir, 'claude', null, r.name, {
      projectDir: projects.includes(r.dir) ? r.dir : null,
      resumeSessionId: r.entry.sessionId,
    });
  }, [spawnSessionAt, projects, state.tabs, dispatch, handleSelect]);

  const handleResumeSession = useCallback((dir: string, entry: SessionHistoryEntry) => {
    const name = sessionNames[entry.sessionId] || entry.preview.slice(0, 30) || UNNAMED_SESSION;
    handleResumeRecent({ dir, entry, name, at: 0 });
  }, [handleResumeRecent, sessionNames]);

  /** Takes a recap topic to a session of its own, beside its session in the
   *  list: a copy of the whole session, or a fresh one from a brief the recap
   *  model writes. Its first message lands in the input, not sent: you look
   *  it over. See docs/features/recap.md. */
  const handleForkTopic = useCallback(async (tab: Tab, topic: RecapTopic, mode: ForkMode) => {
    const key = recapKey(tab);
    if (!key) return;
    const base = { projectDir: tab.projectDir, agent: tab.agent, model: tab.model, parentId: tab.id };
    const from = { title: topic.title, fromTurn: topic.fromTurn };
    if (mode === 'context') {
      spawnSessionAt(tab.cwd, 'claude', null, topic.title, {
        ...base, resumeSessionId: key.sessionId, fork: { from: key.sessionId, copy: true, topic: from }, prompt: forkPrompt(topic),
      });
      return;
    }
    const s = getSettings();
    const brief = await ipc.topicBrief(tab.id, key.agent, tab.cwd, key.sessionId, s.recapModel, s.recapLanguage, topic);
    spawnSessionAt(tab.cwd, 'claude', null, topic.title, { ...base, fork: { from: key.sessionId, topic: from }, prompt: brief });
  }, [spawnSessionAt]);

  const handleImportSession = useCallback(async (dir: string) => {
    const sessionId = await ipc.importSession(dir, () => notice.busy('Importing the session…'))
      .catch((e) => { notice.error(`Couldn't import: ${String(e)}`); return null; });
    if (sessionId) {
      // The new row in the sidebar is the result; the notice just steps aside.
      notice.clear();
      spawnSessionAt(dir, 'claude', null, UNNAMED_SESSION, {
        projectDir: projects.includes(dir) ? dir : null,
        resumeSessionId: sessionId,
      });
    }
  }, [spawnSessionAt, projects]);

  // --- To-Do ↔ session bridge ---------------------------------------------

  /** Hands a task's own text to a session. A live session gets it now; a
   *  dormant one is woken and gets it as soon as its hooks report in. Never
   *  submitted — the text lands in the prompt and you decide. */
  const deliverPrompt = useCallback((tab: Tab, text: string) => {
    if (tab.dormant || !spawnedRef.current.has(tab.id)) {
      pendingPromptRef.current.set(tab.id, text);
      startPty(tab);
      dispatch({ type: 'wake', tabId: tab.id });
    } else {
      ipc.writeToPty(tab.id, bracketedPaste(text));
    }
  }, [startPty, dispatch]);

  /** ⋯ → Start Claude session. A task with a project starts there; one without
   *  gets a scratch session, exactly like ⌘N. The task is linked and marked in
   *  progress — never completed, which stays your call. */
  const handleStartSessionFromTask = useCallback(async (task: Task) => {
    const cwd = task.projectDir
      ?? await ipc.createScratchDir(crypto.randomUUID().slice(0, 8)).catch(() => null);
    if (!cwd) return;
    const tab = spawnSessionAt(cwd, 'claude', null, task.title.slice(0, 40) || UNNAMED_SESSION, {
      projectDir: task.projectDir,
      prompt: taskPrompt(task),
    });
    linkSession(task.id, tab.id);
    if (!task.inProgress) updateTask(task.id, { inProgress: true });
  }, [spawnSessionAt]);

  const handleAddTaskToSession = useCallback((task: Task, sessionId: string) => {
    const tab = state.tabs.find((t) => t.id === sessionId);
    if (!tab) return;
    linkSession(task.id, tab.id);
    if (!task.inProgress) updateTask(task.id, { inProgress: true });
    deliverPrompt(tab, taskPrompt(task));
    handleSelect(tab.id);
  }, [state.tabs, deliverPrompt, handleSelect]);

  /** The inverse: capture something you noticed mid-session as a task, without
   *  leaving the session's context behind — it arrives pre-filed under the
   *  session's project and linked back to it. */
  const handleCreateTaskFromSession = useCallback((tabId: string) => {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const task = addTask({ title: '', projectDir: tab.projectDir, sessionIds: [tab.id] });
    setSelectedTaskId(task.id);
    setView('todo');
  }, [state.tabs]);

  // --- visibility, waking, auto-sleep -------------------------------------

  /** Every session with a live terminal on screen — one per pane, not just the
   *  focused one. A session reading its transcript full-screen is excluded: its
   *  terminal is hidden and needs no live process behind it. */
  const visible = useMemo(() => {
    if (!onSessions || onLogbook) return new Set<string>();
    const ids = visibleSessionIds(layout);
    for (const id of ids) {
      const tab = state.tabs.find((t) => t.id === id);
      if (!tab || tab.archived) { ids.delete(id); continue; }
      if (sessionModeOf(tab, mdTabs, settings.showMarkdownToggle) === 'markdown') ids.delete(id);
    }
    return ids;
  }, [onSessions, onLogbook, layout, state.tabs, mdTabs, settings.showMarkdownToggle]);
  visibleTabIdsRef.current = visible;

  useEffect(() => {
    for (const id of visible) {
      const tab = state.tabs.find((t) => t.id === id);
      if (!tab?.dormant) continue;
      startPty(tab);
      dispatch({ type: 'wake', tabId: id });
    }
  }, [visible, state.tabs, startPty, dispatch]);

  useEffect(() => {
    const timer = setInterval(() => {
      const threshold = autoSleepMsRef.current;
      if (threshold <= 0) {
        idleSinceRef.current.clear();
        return;
      }
      const now = Date.now();
      const onScreen = visibleTabIdsRef.current;
      for (const tab of tabsRef.current) {
        const eligible =
          tab.kind === 'claude' && !tab.dormant && !tab.exited && !tab.archived &&
          tab.status === 'idle' && !!tab.resumeSessionId && !onScreen.has(tab.id) &&
          !staysAwake(tab, tabsRef.current);
        if (!eligible) {
          idleSinceRef.current.delete(tab.id);
          continue;
        }
        const since = idleSinceRef.current.get(tab.id);
        if (since === undefined) idleSinceRef.current.set(tab.id, now);
        else if (now - since >= threshold) void sleepOffScreen(tab.id);
      }
    }, SLEEP_CHECK_MS);
    return () => clearInterval(timer);
  }, [sleepOffScreen]);

  // --- keyboard -----------------------------------------------------------

  const openRef = useRef(state.open);
  openRef.current = state.open;
  /** Keyboard navigation, read through a ref by the one key listener:
   *  'settings', 'waiting' (the session that most recently started waiting
   *  on you — cmux's "jump to latest unread"), or a session id. */
  const keyNavRef = useRef<(target: string) => void>(() => {});
  keyNavRef.current = (target) => {
    if (target === 'settings') { setShowSettings(true); setShowArchive(false); setReaderTarget(null); return; }
    if (target === 'waiting') {
      const waiting = state.tabs
        .filter((t) => !t.archived && t.status === 'requires_response')
        .sort((a, b) => (b.statusChangedAt ?? 0) - (a.statusChangedAt ?? 0))[0];
      if (waiting) handleSelect(waiting.id);
      return;
    }
    handleSelect(target);
  };

  // Capture phase, so these fire before the focused xterm swallows the key.
  // Every binding here was checked against the existing map (⌘F find-in-reader,
  // ⌘⇧V preview, Ctrl+V paste, Esc interrupt) — see docs/features/command-palette.md.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      // ⌘N opens the dialog on Inbox + Claude; ⌘N again starts exactly that,
      // so the old one-keystroke session is two keystrokes, never a form.
      if (key === 'n' && !e.shiftKey) {
        e.preventDefault();
        if (newOpenRef.current) { setNewOpen(false); void newSession(newDefaultDirRef.current); } else setNewOpen(true);
      }
      // ⌘⇧P kept as an alias: it was the palette's key before ⌘K, and muscle
      // memory outlives a release note.
      else if (key === 'k' || (key === 'p' && e.shiftKey)) { e.preventDefault(); setPaletteOpen((v) => !v); }
      else if (key === 'b' && !e.shiftKey) { e.preventDefault(); setSidebarOpen((v) => !v); }
      else if (key === 'i' && !e.shiftKey) { e.preventDefault(); setInspectorOpen((v) => !v); }
      else if (key === 'f' && e.shiftKey) { e.preventDefault(); setFocusMode((v) => !v); }
      // Terminal-standard splits. On macOS ⌘ never reaches the pty; elsewhere
      // Ctrl+D is EOF, so the split lives on Ctrl+Shift+D instead.
      else if (key === 'd' && (IS_MAC ? e.metaKey : e.shiftKey)) {
        e.preventDefault();
        const down = IS_MAC ? e.shiftKey : e.altKey;
        dispatch({ type: 'splitShell', edge: down ? 'bottom' : 'right' });
      }
      else if (key === ',' && !e.shiftKey) { e.preventDefault(); keyNavRef.current('settings'); }
      else if (key === 'u' && e.shiftKey) { e.preventDefault(); keyNavRef.current('waiting'); }
      // ⌘1…9 picks a tab by position — ⌘1 is the newest when tabs open on the left.
      else if (IS_MAC && e.metaKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
        const id = openRef.current[Number(e.key) - 1];
        if (id) { e.preventDefault(); keyNavRef.current(id); }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [newSession, dispatch]);

  // Escape leaves focus mode. Not registered in capture: a bare Escape belongs
  // to the terminal (it interrupts Claude), so this only runs if nothing else
  // claimed it — which is the case exactly when the terminal isn't focused.
  useEffect(() => {
    if (!focusMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.xterm-helper-textarea:focus')) {
        setFocusMode(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusMode]);

  // A peek closes on losing focus — Escape or a click outside — and never on
  // the pointer leaving. Reaching a file deep in the tree walks the cursor past
  // the panel's edges, and a mouseleave rule would cancel the errand halfway.
  useEffect(() => {
    if (filesMode !== 'peek') return;
    // A menu opened from the tree (Show in Finder) is portaled outside the
    // panel. Treating a click on it as "outside" unmounted the tree — and the
    // menu with it — before the item could fire; Escape in it closed the whole
    // panel instead of just the menu.
    const menuOpen = () => document.querySelector('[role="menu"]') !== null;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !menuOpen()) setFilesMode('hidden'); };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest('[data-files-panel]') || target?.closest('[data-files-edge]')) return;
      if (target?.closest('[role="menu"]')) return;
      setFilesMode('hidden');
    };
    document.addEventListener('keydown', onKey);
    // Capture, so a click that opens something else still dismisses first.
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [filesMode]);

  const [draggingFilesSeam, startFilesSeam] = useDragValue(
    (e) => {
      const panel = filesPanelRef.current;
      if (!panel) return null;
      return panel.getBoundingClientRect().right - e.clientX;
    },
    (width) => setFilesWidth(Math.min(480, Math.max(200, width))),
  );

  const [draggingSidebar, startSidebarSeam] = useDragValue(
    (e) => e.clientX,
    (x) => setSidebarWidth(Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, x))),
  );

  // --- the pane grid ------------------------------------------------------

  const focusedPaneContent = activeContent(findPane(layout, layout.focusedPaneId));
  const gridRef = useRef<HTMLDivElement>(null);
  const panes = panesOf(layout.grid).length;

  // What's being dragged right now, if anything — one window listener rather
  // than a flag threaded through every drag source. The drop zones only mount
  // while this is set, so they never sit between the pointer and a terminal.
  //
  // `dragstart` must be BUBBLE phase: React attaches its handlers at the root
  // container, so a source only calls `setData` as the event bubbles, and a
  // capture-phase listener here would read an empty `types`.
  const [drag, setDrag] = useState<PaneContent | null>(null);
  const dragging = drag !== null;
  useEffect(() => {
    const onStart = (e: DragEvent) => {
      if (!e.dataTransfer || !isPaneDrag(e.dataTransfer.types)) return;
      setDrag(readDragContent(e.dataTransfer));
    };
    const onEnd = () => setDrag(null);
    window.addEventListener('dragstart', onStart);
    window.addEventListener('dragend', onEnd, true);
    return () => {
      window.removeEventListener('dragstart', onStart);
      window.removeEventListener('dragend', onEnd, true);
    };
  }, []);

  /** A view dropped on a pane: an edge splits it off, the centre shows it in
   *  that pane instead. `splitPane` degrades to a plain show when the pane has
   *  no room, so there is nothing to check for here. */
  const handleDropView = useCallback((content: PaneContent, paneId: string, zone: Edge | 'center') => {
    setDrag(null);
    setFilesMode((m) => (m === 'peek' ? 'hidden' : m));
    const pane = findPane(layout, paneId);
    // Splitting a pane off the very thing it is showing would empty it and
    // collapse it right back — the same pane, a new id, and its terminal
    // remounted for nothing.
    if (zone !== 'center' && pane && splitWouldEmpty(pane, content)) return;
    dispatch(zone === 'center'
      ? { type: 'showIn', content, paneId }
      : { type: 'splitTo', content, paneId, edge: zone });
  }, [layout, dispatch]);

  /** "Put this on the workspace", with no question about where. The menus use
   *  this; drag is for when you care about the geometry. */
  const addToWorkspace = useCallback((content: PaneContent) => {
    setView('sessions');
    setShowSettings(false);
    setShowArchive(false);
    setFilesMode((m) => (m === 'peek' ? 'hidden' : m));
    dispatch({ type: 'addToWorkspace', content });
  }, [dispatch]);

  const [draggingCol, startColSeam] = useDragValue(
    (e) => {
      const g = gridRef.current;
      if (!g) return null;
      const r = g.getBoundingClientRect();
      return (e.clientX - r.left) / r.width;
    },
    (frac) => dispatch({ type: 'seam', axis: 'col', frac }),
  );
  const [draggingRow, startRowSeam] = useDragValue(
    (e) => {
      const g = gridRef.current;
      if (!g) return null;
      const r = g.getBoundingClientRect();
      return (e.clientY - r.top) / r.height;
    },
    (frac) => dispatch({ type: 'seam', axis: 'row', frac }),
  );

  // An L-shaped grid splits only one of its rows, so the vertical seam has to
  // stop at the row that isn't split (and vice versa).
  const bands = seamBands(layout.grid);
  const colSeamShown = bands.vertical[0] || bands.vertical[1];
  const rowSeamShown = bands.horizontal[0] || bands.horizontal[1];

  /** How many panes each open tab holds, for the strip's badge. */
  const paneCounts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const id of state.open) {
      const l = state.layouts[id];
      if (l) out[id] = panesOf(l.grid).length;
    }
    return out;
  }, [state.open, state.layouts]);
  const activeCanRead = settings.showMarkdownToggle && activeTab?.kind === 'claude' && !!activeTab.resumeSessionId;
  const activeMode = sessionModeOf(activeTab, mdTabs, settings.showMarkdownToggle);

  /** Close one view. A split's shell is *gone* when its pane closes — like
   *  closing a split in any terminal — while Claude, Files or another
   *  session's view only leave the screen. */
  const handleCloseView = useCallback((key: string) => {
    for (const p of layout.panes) {
      const c = p.contents.find((x) => contentKey(x) === key);
      if (c?.kind === 'session' && c.tool === 'shell' && c.n) {
        const id = shellPtyId(c.sessionId, c.n);
        ipc.killPty(id);
        disposeTerminal(id);
        spawnedRef.current.delete(id);
      }
    }
    dispatch({ type: 'closeView', key });
  }, [layout, dispatch]);

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? null;
  const linkedTasks = useMemo(
    () => (currentTabId ? tasks.filter((t) => t.sessionIds.includes(currentTabId)) : []),
    [tasks, currentTabId],
  );
  const sessions = useMemo(() => state.tabs.filter((t) => t.kind !== 'file'), [state.tabs]);
  /** Which file the explorer should mark as open — the focused pane's, if it
   *  is showing one. */
  const activeFilePath = focusedPaneContent?.kind === 'file' ? focusedPaneContent.path : null;
  const sidebarShown = sidebarOpen && !focusMode;
  /** The destinations at the foot of the project rail. */
  const nav = {
    sessions: () => { setView('sessions'); setShowSettings(false); setShowArchive(false); setReaderTarget(null); },
    todo: () => { setView('todo'); setShowSettings(false); setShowArchive(false); setReaderTarget(null); },
    jira: () => { setView('jira'); setShowSettings(false); setShowArchive(false); setReaderTarget(null); },
    library: () => { setShowArchive((v) => !v); setShowSettings(false); setView('sessions'); },
    settings: () => { setSettingsCategory(undefined); setShowSettings((v) => !v); setShowArchive(false); setView('sessions'); },
  };
  const inspectorShown = inspectorOpen && !focusMode && activeTab !== null && onSessions;
  const pinnedProjects = settings.pinnedProjects ?? [];

  /** Everything a session can have done to it — one object, handed to the
   *  sidebar row, the tab and the inspector, which all open the same menu. */
  const sessionActions: SessionActions = {
    rename: (tabId, name) => dispatch({ type: 'rename', tabId, name }),
    setProject: (tabId, projectDir) => dispatch({ type: 'setProject', tabId, projectDir }),
    togglePin: (tabId) => {
      const tab = state.tabs.find((t) => t.id === tabId);
      if (tab) dispatch({ type: 'pin', tabId, pinned: !tab.pinned });
    },
    createTask: handleCreateTaskFromSession,
    openBeside: (tabId) => {
      const tab = state.tabs.find((t) => t.id === tabId);
      if (tab) addToWorkspace(sessionContent(tabId, tab.kind === 'claude' ? 'claude' : 'shell'));
    },
    openDirectory: (dir) => ipc.openDirectory(dir),
    openInVscode: handleOpenInVscode,
    sleep: (tabId) => { void sleepOffScreen(tabId); },
    archive: handleArchive,
    close: (tabId) => { void handleClose(tabId); },
  };
  const projectActions: ProjectActions = {
    newSession: (dir, kind) => { void newSession(dir, kind); },
    togglePin: (dir) => patchSettings({
      pinnedProjects: pinnedProjects.includes(dir) ? pinnedProjects.filter((d) => d !== dir) : [...pinnedProjects, dir],
    }),
    openDirectory: (dir) => ipc.openDirectory(dir),
    importSession: (dir) => { void handleImportSession(dir); },
    remove: (dir) => { void handleRemoveProject(dir); },
  };

  return (
    <div className="relative flex flex-col h-screen bg-background text-foreground">
      {/* The title bar holds context and status — never navigation, which
          lives in one block at the top of the sidebar. On macOS this row *is*
          the window's title bar (`titleBarStyle: Overlay`), so the left pad
          clears the real traffic lights, which tauri.conf.json centres on it. */}
      {!focusMode && (
        <header
          data-tauri-drag-region
          className={cn(
            'relative flex items-center gap-2 px-2 shrink-0 border-b border-border bg-card',
            IS_MAC ? 'h-[46px] pl-[84px]' : 'h-10',
          )}
        >
          <button
            type="button"
            aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            title={`${sidebarOpen ? 'Hide' : 'Show'} sidebar  ⌘B`}
            className={cn(ICON_BUTTON, 'w-7 h-7')}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <PanelLeft size={15} />
          </button>
          {/* The one search: jump to any session or project. Centred on the
              window, not on what's left over, so it doesn't drift as the two
              ends change width. Where you are is the rail's and the tab's job. */}
          <button
            type="button"
            aria-label="Search sessions"
            title="Go to a session or project  ⌘K"
            className="absolute left-1/2 -translate-x-1/2 flex items-center gap-2 w-[min(380px,40vw)] h-[26px] px-2.5 rounded-sm border border-border bg-background text-[12px] text-muted-foreground cursor-pointer font-inherit text-left hover:border-border-hover hover:text-dim"
            onClick={() => setPaletteOpen(true)}
          >
            <Search size={12} className="shrink-0" />
            <span className="flex-1 truncate">Search sessions and projects…</span>
            <kbd className="px-1 rounded-[3px] border border-border-hover font-mono text-[10.5px] leading-4 text-muted-foreground">⌘K</kbd>
          </button>
          <div className="ml-auto flex items-center gap-1.5">
            <UsageMeter
              tabs={state.tabs}
              onOpenLogbook={() => { nav.sessions(); setProjectHome(false); setLogbookOpen(true); setOnLogbook(true); }}
              onOpenProviders={() => { setSettingsCategory('providers'); setShowSettings(true); setShowArchive(false); setView('sessions'); }}
            />
            {/* The window's right edge toggles the window's right panel, as
                the left corner toggles the left one. */}
            {onSessions && activeTab && (
              <>
                <span className="w-px h-4 bg-border" aria-hidden="true" />
                <button
                  type="button"
                  aria-label="Session details"
                  aria-pressed={inspectorShown}
                  title="Session details  ⌘I"
                  className={cn(ICON_BUTTON, 'w-7 h-7', inspectorShown && 'bg-selected text-foreground')}
                  onClick={() => setInspectorOpen((v) => !v)}
                >
                  <PanelRight size={15} />
                </button>
              </>
            )}
          </div>
        </header>
      )}

      <div className="flex flex-1 min-h-0">
        {!focusMode && (
          <ProjectRail
            projects={projects}
            tabs={state.tabs}
            lastUsed={lastUsed}
            scope={scope}
            onSessionsScreen={view === 'sessions' && !showSettings && !showArchive}
            pinnedProjects={pinnedProjects}
            actions={projectActions}
            onScopeChange={handleScopeChange}
            onAddProject={handleAddProject}
            view={view}
            showSettings={showSettings}
            showArchive={showArchive}
            todoCount={tasks.filter((t) => !t.done).length}
            onShowTodo={nav.todo}
            onShowJira={jiraActive ? nav.jira : undefined}
            onToggleArchive={nav.library}
            onToggleSettings={nav.settings}
          />
        )}
        {sidebarShown && (
          <>
            <div style={{ width: sidebarWidth }} className="shrink-0 min-w-0">
              <SessionsSidebar
                tabs={state.tabs}
                selectedId={onSessions ? currentTabId : null}
                projects={projects}
                lastUsed={lastUsed}
                scope={scope}
                pinnedProjects={pinnedProjects}
                actions={sessionActions}
                projectActions={projectActions}
                onOpenNewSession={() => setNewOpen(true)}
                onSelect={handleSelect}
                onOpenCalls={(id) => { handleSelect(id); setInspectorOpen(true); }}
                modelCalls={approvals.size ? [...modelCalls, ...[...approvals.values()].map((ap): CallRow => ({
                  id: ap.requestId, tabId: ap.tabId, name: ap.name, state: 'waiting', makesImages: false, startedAt: Date.now(), cost: ap.estimate,
                }))] : modelCalls}
              />
            </div>
            <Seam
              orientation="vertical"
              dragging={draggingSidebar}
              onStart={startSidebarSeam}
              className="relative shrink-0"
            />
          </>
        )}

        <main className="relative flex flex-col flex-1 min-w-0 min-h-0" data-terminal-area>
          {onSessions && (state.open.length > 0 || logbookOpen) && (
            <SessionTabs
              extra={logbookOpen ? {
                label: 'Logbook',
                icon: <BarChart3 size={13} className="shrink-0" />,
                active: onLogbook,
                onSelect: () => setOnLogbook(true),
                onClose: () => { setLogbookOpen(false); setOnLogbook(false); },
              } : null}
              open={state.open}
              tabs={state.tabs}
              current={state.current}
              paneCounts={paneCounts}
              onSelect={handleSelect}
              onHide={(id) => {
                // A tab's splits go with it — like closing a terminal tab —
                // so a later split starts a fresh shell, not this one again.
                killShells(id);
                dispatch({ type: 'hide', tabId: id });
              }}
              onNew={() => setNewOpen(true)}
              projects={projects}
              actions={sessionActions}
              trailing={focusMode || !activeTab ? undefined : (
                <>
                  <RecapSection
                    key={activeTab.id} tab={activeTab} prefs={settings} slot={recapSlot}
                    onFork={(topic, mode) => handleForkTopic(activeTab, topic, mode)}
                    forks={recapForks} onOpenFork={handleSelect}
                    onAsk={(text) => {
                      // The question goes to the terminal: bring it back if
                      // another view or the transcript stands in its place.
                      dispatch({ type: 'addToWorkspace', content: sessionContent(activeTab.id) });
                      if (activeMode === 'markdown') setSessionMode(activeTab.id, 'terminal');
                      deliverPrompt(activeTab, text);
                      focusTerminal(activeTab.id);
                    }}
                    onOpenTurn={activeCanRead && activeTab.agent !== 'qwen' ? (turn) => {
                      if (activeMode === 'terminal') setSessionMode(activeTab.id, 'markdown');
                      dispatch({ type: 'addToWorkspace', content: sessionContent(activeTab.id) });
                      setMdView('rendered');
                      setGoTo({ tabId: activeTab.id, turn });
                    } : undefined}
                  />
                  <SessionControls
                    canRead={!!activeCanRead}
                    mode={activeMode}
                    splitDirection={splitDirection}
                    onSetMode={(mode) => setSessionMode(activeTab.id, mode)}
                    onSetSplitDirection={setSplitDirection}
                    onSplitShell={(edge) => dispatch({ type: 'splitShell', edge })}
                  />
                </>
              )}
            />
          )}
          <div className="flex flex-1 min-h-0">
          <div className="relative flex-1 min-w-0">
          {/* The current tab's panes. A tab is a session; its splits live here,
              and switching tabs swaps the whole layout. Drag a pane's header
              onto another pane's edge to re-split, or a sidebar row onto an
              edge to put another session beside this one. */}
          {onSessions && onLogbook && (
            <div className="absolute inset-0 z-10 bg-background">
              <HomeScreen projects={projects} onAddProject={handleAddProject} onOpenSession={handleResumeSession} />
            </div>
          )}
          {/* `isolate`: the grid is its own stacking context. xterm's layers
              carry their own z-index (the WebGL link canvas is z-index 2,
              terminal-sized, transparent); without this they compete with
              everything laid over the main area and win against a z-auto
              view such as the project page, which then shows but can't be
              clicked. */}
          <div
            ref={gridRef}
            data-pane-grid
            className={cn('absolute inset-0 grid isolate', !onGrid && 'hidden')}
            style={{
              gridTemplateColumns: `${layout.colFrac}fr ${1 - layout.colFrac}fr`,
              gridTemplateRows: `${layout.rowFrac}fr ${1 - layout.rowFrac}fr`,
            }}
          >
            {panesOf(layout.grid).map((paneId) => {
              const pane = findPane(layout, paneId);
              if (!pane) return null;
              const rect = paneRect(layout.grid, paneId);
              const focused = paneId === layout.focusedPaneId;
              const active = activeContent(pane);
              // A lone pane showing one thing needs no header: the tab above
              // already says what it is.
              const header = panes > 1 || pane.contents.length > 1;

              return (
                <div
                  key={paneId}
                  data-pane={paneId}
                  className={cn(
                    'relative flex flex-col min-w-0 min-h-0 overflow-hidden',
                    panes > 1 && 'border-r border-b border-border',
                  )}
                  style={{
                    gridRow: `${rect.row + 1} / span ${rect.rowSpan}`,
                    gridColumn: `${rect.col + 1} / span ${rect.colSpan}`,
                  }}
                  onMouseDownCapture={() => dispatch({ type: 'focusPane', paneId })}
                >
                  {header && (
                    <PaneTabs
                      contents={pane.contents}
                      activeKey={pane.activeKey}
                      tabs={state.tabs}
                      ownSessionId={state.current}
                      paneFocused={focused}
                      onActivate={(key) => dispatch({ type: 'activateTab', paneId, key })}
                      onClose={handleCloseView}
                      onDrop={(dropped, beforeKey) =>
                        dispatch({ type: 'showIn', content: dropped, paneId, beforeKey })}
                    />
                  )}

                  <div className="relative flex-1 min-h-0">
                    {pane.contents.length === 0 ? (
                      <div className="absolute inset-0">
                        <HomeScreen projects={projects} onAddProject={handleAddProject} onOpenSession={handleResumeSession} />
                      </div>
                    ) : (
                      // Every tab stays mounted and the inactive ones hide:
                      // unmounting one would drop its xterm buffer and re-wrap
                      // the whole scrollback on the way back.
                      pane.contents.map((content) => {
                        const key = contentKey(content)!;
                        const shown = key === contentKey(active);
                        return (
                          <div
                            key={key}
                            className={cn('absolute inset-0 flex', !shown && 'invisible pointer-events-none')}
                          >
                            {content.kind === 'file' ? (
                              <PaneFile
                                content={content}
                                active={onGrid && shown}
                                onOpenFile={(dir, path) =>
                                  dispatch({ type: 'showIn', content: { kind: 'file', dir, path }, paneId })}
                              />
                            ) : content.kind === 'diff' ? (
                              <DiffView
                                dir={content.dir}
                                path={content.path}
                                commit={content.commit}
                                onOpenFile={(dir, path) =>
                                  dispatch({ type: 'showIn', content: { kind: 'file', dir, path }, paneId })}
                              />
                            ) : (
                              (() => {
                                const session = state.tabs.find((t) => t.id === content.sessionId);
                                if (!session) return null;
                                const approval = approvals.get(session.id);
                                return (
                                  <>
                                  <SessionWorkspace
                                    session={session}
                                    tool={content.tool}
                                    shellN={content.n}
                                    active={onGrid && shown}
                                    paneFocused={focused}
                                    mode={sessionModeOf(session, mdTabs, settings.showMarkdownToggle)}
                                    splitDirection={splitDirection}
                                    mdView={mdView}
                                    onSetMdView={setMdView}
                                    showMarkdownToggle={settings.showMarkdownToggle}
                                    goTo={goTo?.tabId === session.id ? goTo : undefined}
                                    onWent={() => setGoTo(null)}
                                    onInterrupt={() => dispatch({ type: 'interrupt', tabId: session.id })}
                                    onNeedShell={() => startShell(session, content.n)}
                                  />
                                  {approval && <ApprovalCard approval={approval} onDecide={(d) => decide(approval, d)} />}
                                  </>
                                );
                              })()
                            )}
                          </div>
                        );
                      })
                    )}
                    {dragging && (
                      <PaneDropZones
                        canSplit={{
                          vertical: rect.colSpan > 1 && !splitWouldEmpty(pane, drag),
                          horizontal: rect.rowSpan > 1 && !splitWouldEmpty(pane, drag),
                        }}
                        onDropContent={(dropped, zone) => handleDropView(dropped, paneId, zone)}
                      />
                    )}
                  </div>
                </div>
              );
            })}

            {colSeamShown && (
              <Seam
                orientation="vertical"
                dragging={draggingCol}
                onStart={startColSeam}
                className="absolute"
                style={{
                  left: `${layout.colFrac * 100}%`,
                  top: bands.vertical[0] ? 0 : `${layout.rowFrac * 100}%`,
                  bottom: bands.vertical[1] ? 0 : `${(1 - layout.rowFrac) * 100}%`,
                }}
              />
            )}
            {rowSeamShown && (
              <Seam
                orientation="horizontal"
                dragging={draggingRow}
                onStart={startRowSeam}
                className="absolute"
                style={{
                  top: `${layout.rowFrac * 100}%`,
                  left: bands.horizontal[0] ? 0 : `${layout.colFrac * 100}%`,
                  right: bands.horizontal[1] ? 0 : `${(1 - layout.colFrac) * 100}%`,
                }}
              />
            )}
            {(draggingCol || draggingRow) && (
              <div className={cn('fixed inset-0 z-50', draggingCol ? 'cursor-col-resize' : 'cursor-row-resize')} />
            )}
          </div>
          </div>
          <div ref={setRecapSlot} className={cn('flex shrink-0 min-h-0', !onGrid && 'hidden')} />
          </div>

          {view === 'jira' && jiraActive && !overlaysUp && (
            <div className="absolute inset-0 flex bg-background">
              <JiraView
                sessions={sessions}
                onOpenSession={handleSelect}
                onNewSession={(key, summary) => { setNewIssue({ key, summary }); setNewOpen(true); }}
              />
            </div>
          )}

          {view === 'todo' && !overlaysUp && (
            <div className="absolute inset-0 flex bg-background">
              <TodoView
                projects={projects}
                sessions={sessions}
                selectedTaskId={selectedTaskId}
                onSelectTask={setSelectedTaskId}
                onStartSession={(task) => { void handleStartSessionFromTask(task); }}
                onAddToSession={handleAddTaskToSession}
              />
              {selectedTask && (
                <TaskInspector
                  task={selectedTask}
                  projects={projects}
                  sessions={sessions}
                  onClose={() => setSelectedTaskId(null)}
                  onOpenSession={handleSelect}
                  onStartSession={() => { void handleStartSessionFromTask(selectedTask); }}
                />
              )}
            </div>
          )}

          {onSessions && projectHome && scope !== ALL && (
            <div className="absolute inset-0 bg-background">
              <ProjectHome
                name={scopeDir ? folderName(scopeDir) : 'Inbox'}
                dir={scopeDir}
                hue={scopeDir
                  ? { background: `hsl(${projectHue(Math.max(0, projects.indexOf(scopeDir)))} 60% 62%)` }
                  : { boxShadow: 'inset 0 0 0 1px var(--muted-foreground)' }}
                sessions={sessions.filter((t) => !t.archived && inScope(t, scope)).sort(bySessionOrder(lastUsed))}
                lastUsed={lastUsed}
                now={Date.now()}
                onNewSession={(kind) => { void newSession(scopeDir, kind); }}
                onOpenDirectory={(dir) => ipc.openDirectory(dir)}
                onSelect={handleSelect}
              />
            </div>
          )}
          {showArchive && (
            <div className="absolute inset-0 bg-background">
              <SessionHistoryPanel
                projects={historyDirs}
                sessionNames={sessionNames}
                onResume={handleResumeSession}
                onRead={(dir, entry) => setReaderTarget({ projectDir: dir, entry })}
              />
            </div>
          )}
          {readerTarget && (
            <div className="absolute inset-0 bg-background z-10">
              <SessionReader
                projectDir={readerTarget.projectDir}
                entry={readerTarget.entry}
                onClose={() => setReaderTarget(null)}
                onResume={handleResumeSession}
              />
            </div>
          )}
          {showSettings && (
            <div className="absolute inset-0 bg-background">
              <SettingsView key={settingsCategory} initialCategory={settingsCategory} onOpenFile={(dir, path) => addToWorkspace({ kind: 'file', dir, path })} />
            </div>
          )}
        </main>

        {inspectorShown && activeTab && (
          <SessionInspector
            session={activeTab}
            projects={projects}
            lastUsedAt={activeTab.resumeSessionId ? lastUsed.get(activeTab.resumeSessionId) : undefined}
            linkedTasks={linkedTasks}
            actions={sessionActions}
            onClose={() => setInspectorOpen(false)}
            onOpenTask={(taskId) => { setSelectedTaskId(taskId); setView('todo'); }}
            onWritesSeen={(count) => dispatch({ type: 'writesSeen', tabId: activeTab.id, count })}
          />
        )}
        {/* The file explorer, back on the right edge where it was. Docked it
            takes a column; peeked it lays over the grid, which is the mode
            that matters — you come here to grab one file and drag it into a
            pane, and the terminal must not rewrap for that. */}
        {!filesPinned && onSessions && <FilesEdge onPeek={() => setFilesMode('peek')} />}
        {filesPinned && (
          <>
            <Seam
              orientation="vertical"
              dragging={draggingFilesSeam}
              onStart={startFilesSeam}
              className="relative shrink-0"
            />
            <div
              ref={filesPanelRef}
              data-files-panel
              style={{ width: filesWidth }}
              className="shrink-0 border-l border-border overflow-hidden"
            >
              <FileExplorerPanel
                projects={projects}
                activePath={activeFilePath}
                onOpenFile={(dir, path) => addToWorkspace({ kind: 'file', dir, path })}
                pinned
                onTogglePin={() => setFilesMode('peek')}
                session={onSessions ? activeTab : null}
                onOpenDiff={(dir, path, commit) => addToWorkspace({ kind: 'diff', dir, path, commit })}
              />
            </div>
          </>
        )}
      </div>

      {filesMode === 'peek' && (
        <div
          data-files-panel
          style={{ width: filesWidth }}
          className="absolute right-0 top-0 bottom-0 z-40 border-l border-border bg-card overflow-hidden shadow-[-18px_0_34px_-18px_rgba(0,0,0,0.9)]"
        >
          <FileExplorerPanel
            projects={projects}
            activePath={activeFilePath}
            onOpenFile={(dir, path) => addToWorkspace({ kind: 'file', dir, path })}
            pinned={false}
            onTogglePin={() => setFilesMode('pinned')}
            session={onSessions ? activeTab : null}
            onOpenDiff={(dir, path, commit) => addToWorkspace({ kind: 'diff', dir, path, commit })}
          />
        </div>
      )}
      {draggingFilesSeam && <div className="fixed inset-0 z-50 cursor-col-resize" />}
      {draggingSidebar && <div className="fixed inset-0 z-50 cursor-col-resize" />}
      <CommandPalette
        open={paletteOpen}
        tabs={sessions}
        onClose={() => setPaletteOpen(false)}
        onSelectTab={handleSelect}
        projects={projects}
        onSelectProject={handleScopeChange}
      />
      <NewSessionDialog
        open={newOpen}
        onOpenChange={(o) => { setNewOpen(o); if (!o) setNewIssue(null); }}
        defaultDir={scopeDir}
        projects={projects}
        counts={projectCounts}
        onStart={(dir, kind, name, prompt, agentOpts) => newSession(dir, kind, name, prompt, agentOpts)}
        onAddProject={handleAddProject}
        initialIssue={newIssue}
        sessions={sessions}
        lastUsed={lastUsed}
        onResume={handleSelect}
      />
      <IssueCard
        sessions={sessions}
        onNewSession={(key, summary) => { setNewIssue({ key, summary }); setNewOpen(true); }}
      />
      <PathCard onOpenFile={(dir, path) => addToWorkspace({ kind: 'file', dir, path })} />
      <ConfirmDialog />
      <Notice />
    </div>
  );
}
