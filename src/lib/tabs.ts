import type { Tab, TabStatus } from '@/types';
import {
  arrangementOf, DEFAULT_ARRANGEMENT, readArrangement, viewFor, viewReducer, type Arrangement, type SessionView, type ViewAction,
} from './session-view';
import { leavesOf, type Size } from './split-tree';
import { isUnnamed } from './sessions';

export interface TabsState {
  tabs: Tab[];
  /** Sessions that have been on screen, latest first: what comes up when the
   *  one you are in closes. */
  recent: string[];
  /** The session on screen, or null for Home. */
  current: string | null;
  /** Each session's own workspace: the views on screen, shells, open files.
   *  Made when the session is first shown, then its own. */
  views: Record<string, SessionView>;
  /** The arrangement last used, which a session shown for the first time takes. */
  last: Arrangement;
}

export const initialTabsState: TabsState = { tabs: [], recent: [], current: null, views: {}, last: DEFAULT_ARRANGEMENT };

/** The workspace on screen, or null on Home. */
export function currentView(state: TabsState): SessionView | null {
  return state.current ? state.views[state.current] ?? null : null;
}

/** Bring a session on screen. `fresh`: one never shown starts with the agent
 *  alone (Settings › Interface), keeping only your tab order. So does one that
 *  would otherwise start with the agent off screen, because that is how you
 *  left the last session: what you type must have somewhere to go. */
function openSession(state: TabsState, tabId: string, fresh = false): TabsState {
  const tab = state.tabs.find((t) => t.id === tabId);
  if (!tab) return state;
  const view = state.views[tabId]
    ?? viewFor(tab.kind, fresh || !leavesOf(state.last.tree).includes('claude') ? { ...DEFAULT_ARRANGEMENT, order: state.last.order } : state.last);
  return {
    ...state,
    recent: [tabId, ...state.recent.filter((id) => id !== tabId)],
    current: tabId,
    views: { ...state.views, [tabId]: view },
    last: arrangementOf(view),
  };
}

/** Take a session off the screen, back to the one before it. */
function leave(state: TabsState, tabId: string): TabsState {
  const next = { ...state, recent: state.recent.filter((id) => id !== tabId) };
  if (state.current !== tabId) return next;
  return next.recent[0] ? openSession(next, next.recent[0]) : { ...next, current: null };
}

/** The session is closed or archived: its shells are gone, so its workspace is. */
function purge(state: TabsState, tabId: string): TabsState {
  const { [tabId]: _gone, ...views } = state.views;
  return leave({ ...state, views }, tabId);
}

export type TabsAction =
  /** `view`: its saved arrangement, for a session restored at startup. */
  | { type: 'add'; tab: Tab; select?: boolean; fresh?: boolean; view?: unknown }
  /** Something done in a session's workspace, by default the one on screen;
   *  `size` is its content area's. */
  | { type: 'view'; tabId?: string; action: ViewAction; size?: Size }
  /** Take a session off the screen. It keeps running. */
  | { type: 'hide'; tabId: string }
  | { type: 'close'; tabId: string }
  | { type: 'select'; tabId: string; fresh?: boolean }
  | { type: 'rename'; tabId: string; name: string }
  /** The auto-namer's suggestion: applied only while the session is still
   *  unnamed, so a name you gave it (at creation or by hand) is never replaced. */
  | { type: 'autoName'; tabId: string; name: string }
  | { type: 'exited'; tabId: string }
  | { type: 'sessionResolved'; tabId: string; sessionId: string }
  | { type: 'status'; tabId: string; status: TabStatus; detail?: string }
  | { type: 'interrupt'; tabId: string }
  | { type: 'wake'; tabId: string }
  | { type: 'sleep'; tabId: string }
  | { type: 'pin'; tabId: string; pinned: boolean }
  | { type: 'gitStart'; tabId: string; oid: string }
  /** One more write outside the machine (PostToolUse). */
  | { type: 'write'; tabId: string }
  /** The transcript's own count, once the inspector has read it — never lowers
   *  the live count. */
  | { type: 'writesSeen'; tabId: string; count: number }
  /** File a session under a project, or `null` to send it back to the Inbox.
   *  Organizational only — `cwd` is untouched, so nothing respawns and no
   *  transcript is orphaned. */
  | { type: 'setProject'; tabId: string; projectDir: string | null }
  | { type: 'archive'; tabId: string; archived: boolean };

/** What a waiting session is asking, for its row and its notification.
 *  Claude Code's permission notice names only the tool ("…permission to use
 *  Bash"); the PreToolUse summary that arrived just before it names the
 *  command, which is what you need to decide. */
export function askDetail(message: string | undefined, lastActivity: string | undefined): string | undefined {
  const text = message?.trim();
  if (!text) return undefined;
  const tool = /permission to use (.+)$/i.exec(text)?.[1];
  return tool ? `Permission · ${lastActivity ?? tool}` : text;
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  const patch = (tabId: string, fn: (tab: Tab) => Tab): TabsState => ({
    ...state,
    tabs: state.tabs.map((t) => (t.id === tabId ? fn(t) : t)),
  });

  switch (action.type) {
    case 'add': {
      const saved = readArrangement(action.view);
      const next = {
        ...state,
        tabs: [...state.tabs, action.tab],
        views: saved ? { ...state.views, [action.tab.id]: viewFor(action.tab.kind, saved) } : state.views,
      };
      // Restoring a workspace adds many sessions and shows none of them: a
      // launch opens on Home, not on whichever one happened to be last.
      return action.select === false ? next : openSession(next, action.tab.id, action.fresh);
    }

    case 'close': {
      if (!state.tabs.some((t) => t.id === action.tabId)) return state;
      return purge({ ...state, tabs: state.tabs.filter((t) => t.id !== action.tabId) }, action.tabId);
    }

    case 'select': {
      if (!state.tabs.some((t) => t.id === action.tabId)) return state;
      const next = openSession(state, action.tabId, action.fresh);
      return {
        ...next,
        // Selecting a "just finished" session is what "seen" means for it.
        tabs: next.tabs.map((t) =>
          t.id === action.tabId && t.justFinished ? { ...t, justFinished: false } : t,
        ),
      };
    }

    case 'hide':
      return leave(state, action.tabId);

    case 'view': {
      const id = action.tabId ?? state.current;
      const view = id ? state.views[id] : null;
      if (!id || !view) return state;
      const next = viewReducer(view, action.action, action.size);
      return next === view ? state : { ...state, views: { ...state.views, [id]: next }, last: id === state.current ? arrangementOf(next) : state.last };
    }

    case 'rename':
      return patch(action.tabId, (t) => ({ ...t, name: action.name }));

    case 'autoName':
      return patch(action.tabId, (t) => (isUnnamed(t.name) ? { ...t, name: action.name } : t));

    case 'exited':
      return patch(action.tabId, (t) => ({ ...t, exited: true }));

    case 'sessionResolved':
      return patch(action.tabId, (t) => ({ ...t, resumeSessionId: action.sessionId }));

    case 'status': {
      const now = Date.now();
      return patch(action.tabId, (t) => {
        // Only work ending counts as "just finished" — idle is Claude's resting
        // state after any turn, so reaching it from anywhere else (new,
        // requires_response) isn't a completion signal. Work ends at the turn,
        // or after it, when the last background task does (`watching`).
        const justFinished = action.status === 'idle' && (t.status === 'working' || t.status === 'watching');
        // The detail means "doing" while working, what still runs while
        // watching, the error while limited, and "asking" while waiting.
        const statusDetail = action.status === 'working' || action.status === 'watching' || action.status === 'limited'
          ? action.detail
          : action.status === 'requires_response'
            ? askDetail(action.detail, t.status === 'working' ? t.statusDetail : undefined)
            : undefined;
        return { ...t, status: action.status, statusChangedAt: now, justFinished, statusDetail, interrupted: undefined };
      });
    }

    // Claude Code's Stop hook explicitly doesn't fire on a user interrupt
    // (Escape/Ctrl+C), so a working session would otherwise stay "working"
    // forever after one. An interrupt always leaves Claude asking what to do
    // next, which is what requires_response already means.
    case 'interrupt': {
      const now = Date.now();
      return patch(action.tabId, (t) =>
        t.kind !== 'claude' || t.status !== 'working'
          ? t
          : { ...t, status: 'requires_response', statusChangedAt: now, justFinished: false, statusDetail: undefined, interrupted: true });
    }

    case 'wake':
      return patch(action.tabId, (t) => ({ ...t, dormant: false }));

    // Put an idle background session back to sleep: its pty is killed but the
    // session stays (dormant), to be respawned via `--resume` when next shown.
    case 'sleep':
      return patch(action.tabId, (t) => ({ ...t, dormant: true, exited: false }));

    case 'pin':
      return patch(action.tabId, (t) => ({ ...t, pinned: action.pinned }));

    case 'write':
      return patch(action.tabId, (t) => ({ ...t, writes: (t.writes ?? 0) + 1 }));

    // The transcript is the record: once Activity has read it, the badge says
    // what Activity lists — down as well as up (a count from before /clear, or
    // from an older build that counted subagents, doesn't linger).
    case 'writesSeen':
      return patch(action.tabId, (t) => ((t.writes ?? 0) === action.count ? t : { ...t, writes: action.count }));

    case 'gitStart':
      // Set once: a session's starting point never moves.
      return patch(action.tabId, (t) => (t.gitStart ? t : { ...t, gitStart: action.oid }));

    case 'setProject':
      return patch(action.tabId, (t) => ({ ...t, projectDir: action.projectDir }));

    case 'archive': {
      const next = patch(action.tabId, (t) => ({
        ...t,
        archived: action.archived,
        // Archiving frees the process; the session is still resumable.
        dormant: action.archived ? true : t.dormant,
      }));
      // Don't leave a session on screen that just left the list.
      return action.archived ? purge(next, action.tabId) : next;
    }
  }
}
