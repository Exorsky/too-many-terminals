/** What a session's workspace shows: one strip of tabs, one view at full
 *  width, and a second one beside the agent when you ask for it.
 *
 *  The agent (Claude; for a shell session, its shells) is the *primary* view.
 *  When two views are up one of them is always the primary, so the state is
 *  the other view (`tab`), whether the primary shares the screen with it
 *  (`split`), and on which side of the primary it sits.
 *
 *  Pure state, no React. See docs/features/session-workspace.md. */
import type { Tab } from '@/types';
import {
  clampFrac, cut, moveShell, removeShell, resizeShells, shellsIn, splitShell, type Edge, type Rect, type ShellTree,
} from './shell-tree';

export type ViewTab = 'claude' | 'transcript' | 'shell' | 'changes' | 'files' | 'recap' | 'details';

/** Default strip order. */
export const VIEW_TABS: ViewTab[] = ['claude', 'transcript', 'shell', 'changes', 'files', 'recap', 'details'];

export const VIEW_LABEL: Record<ViewTab, string> = {
  claude: 'Claude', transcript: 'Transcript', shell: 'Shell', changes: 'Changes', files: 'Files', recap: 'Recap', details: 'Details',
};

/** Where the second view sits; the primary takes the rest. */
export type Side = 'left' | 'right' | 'bottom';

/** The part that is remembered: across restarts, and for the next session. */
export interface Arrangement {
  /** The view on screen, or the one beside the primary. `claude` stands for
   *  the primary, also in a shell session. */
  tab: ViewTab;
  split: boolean;
  side: Side;
  /** The second view's share of the workspace. */
  frac: number;
  order: ViewTab[];
}

export interface OpenFile { dir: string; path: string }
export interface OpenDiff extends OpenFile { commit: string | null }

export interface SessionView extends Arrangement {
  primary: 'claude' | 'shell';
  /** The view that takes your keystrokes. */
  focus: ViewTab;
  /** `next` only grows: a number names a pty, and a killed one's late exit
   *  must not hit a new shell. Shell 0 is a shell session's own process. */
  shells: { tree: ShellTree | null; focused: number; names: Record<number, string>; next: number };
  files: { open: OpenFile[]; active: string | null };
  diff: OpenDiff | null;
}

export const DEFAULT_ARRANGEMENT: Arrangement = { tab: 'claude', split: false, side: 'right', frac: 0.5, order: VIEW_TABS };

/** The tabs a session has. A shell session has no agent to read back. */
export function tabsOf(view: SessionView): ViewTab[] {
  return view.primary === 'claude' ? view.order : view.order.filter((t) => t !== 'claude' && t !== 'transcript' && t !== 'recap');
}

export const onScreen = (view: SessionView): ViewTab[] => (view.split ? [view.primary, view.tab] : [view.tab]);
export const isShown = (view: SessionView, tab: ViewTab): boolean => onScreen(view).includes(tab);

/** The box a view on screen fills. */
export function viewRect(view: SessionView, tab: ViewTab): Rect {
  const whole = { left: 0, top: 0, width: 1, height: 1 };
  if (!view.split) return whole;
  const first = view.side === 'left';
  const [a, b] = cut(whole, view.side === 'bottom' ? 'col' : 'row', first ? view.frac : 1 - view.frac);
  return (tab === view.primary) === first ? b : a;
}

export type ViewAction =
  /** A click on a tab: full width, or in place of the second view. */
  | { type: 'show'; tab: ViewTab }
  /** ⌥-click: beside the primary. */
  | { type: 'beside'; tab: ViewTab }
  /** A tab dropped on the workspace: it goes there, the other view gets the rest. */
  | { type: 'place'; tab: ViewTab; side: Side }
  /** A shortcut that opens a view, and pressed again puts it away. */
  | { type: 'toggle'; tab: ViewTab }
  /** The × at the strip's end: back to the primary alone. */
  | { type: 'single' }
  | { type: 'resize'; frac: number }
  | { type: 'reorder'; tab: ViewTab; before: ViewTab | null }
  | { type: 'focus'; tab: ViewTab }
  | { type: 'newShell'; edge: 'right' | 'bottom' }
  | { type: 'moveShell'; n: number; target: number; edge: Edge }
  | { type: 'closeShell'; n: number }
  | { type: 'renameShell'; n: number; name: string }
  | { type: 'focusShell'; n: number }
  | { type: 'resizeShells'; path: string; frac: number }
  | { type: 'openFile'; file: OpenFile }
  | { type: 'closeFile'; path: string }
  | { type: 'openDiff'; diff: OpenDiff }
  | { type: 'closeDiff' };

/** Beside the primary, the keyboard stays with it: you read and keep typing.
 *  A shell is there to be typed in. */
const focusOf = (view: SessionView): ViewTab => (view.split && view.tab !== 'shell' ? view.primary : view.tab);

function show(view: SessionView, tab: ViewTab): SessionView {
  if (tab === view.primary) return view.split ? { ...view, focus: tab } : { ...view, tab, focus: tab };
  const next = { ...view, tab };
  return { ...next, focus: focusOf(next) };
}

function beside(view: SessionView, tab: ViewTab, side: Side): SessionView {
  if (tab === view.primary) {
    // The primary beside what is already up; alone it has nothing to join.
    return view.tab === view.primary ? view : { ...view, split: true, side, focus: view.primary };
  }
  const next = { ...view, tab, split: true, side };
  return { ...next, focus: focusOf(next) };
}

const single = (view: SessionView): SessionView => ({ ...view, tab: view.primary, split: false, focus: view.primary });

/** A file or diff picked anywhere: its tab comes up, but not over an agent
 *  you are looking at. */
function reveal(view: SessionView, tab: ViewTab): SessionView {
  if (isShown(view, tab)) return view;
  return isShown(view, view.primary) ? beside(view, tab, view.side) : show(view, tab);
}

function addShell(view: SessionView, edge: Edge): SessionView {
  const { tree, focused, names, next: n } = view.shells;
  const taken = Object.values(names);
  let name = 'Shell';
  for (let i = 2; taken.includes(name); i++) name = `Shell ${i}`;
  const at = shellsIn(tree);
  return {
    ...view,
    shells: {
      tree: tree === null ? n : splitShell(tree, at.includes(focused) ? focused : at[0], edge, n),
      focused: n, names: { ...names, [n]: name }, next: n + 1,
    },
  };
}

function reduce(view: SessionView, action: ViewAction): SessionView {
  const { shells } = view;
  switch (action.type) {
    case 'show': return show(view, action.tab);
    case 'beside': return beside(view, action.tab, view.side);
    case 'place': {
      if (action.tab !== view.primary) return beside(view, action.tab, action.side);
      // The primary's own place is said by where the other view sits. It is
      // never under it, so a drop at the bottom has no meaning here.
      if (action.side === 'bottom') return view;
      return beside(view, action.tab, action.side === 'left' ? 'right' : 'left');
    }
    case 'toggle': return isShown(view, action.tab) ? single(view) : show(view, action.tab);
    case 'single': return single(view);
    case 'resize': return { ...view, frac: clampFrac(action.frac) };
    case 'reorder': {
      if (action.tab === action.before) return view;
      const order = view.order.filter((t) => t !== action.tab);
      order.splice(action.before ? order.indexOf(action.before) : order.length, 0, action.tab);
      return { ...view, order };
    }
    case 'focus': return view.focus === action.tab ? view : { ...view, focus: action.tab };
    case 'newShell': return addShell({ ...show(view, 'shell'), focus: 'shell' }, action.edge);
    case 'moveShell':
      if (shells.tree === null) return view;
      return { ...view, focus: 'shell', shells: { ...shells, tree: moveShell(shells.tree, action.n, action.target, action.edge), focused: action.n } };
    case 'closeShell': {
      const tree = removeShell(shells.tree, action.n);
      const { [action.n]: _gone, ...names } = shells.names;
      const next = { ...view, shells: { ...shells, tree, names, focused: shells.focused === action.n ? shellsIn(tree)[0] ?? 0 : shells.focused } };
      // The last one gone, the tab has nothing to show.
      return tree === null && view.tab === 'shell' ? single(next) : next;
    }
    case 'renameShell': {
      const name = action.name.trim();
      return name ? { ...view, shells: { ...shells, names: { ...shells.names, [action.n]: name } } } : view;
    }
    case 'focusShell':
      return view.focus === 'shell' && shells.focused === action.n ? view : { ...view, focus: 'shell', shells: { ...shells, focused: action.n } };
    case 'resizeShells':
      return shells.tree === null ? view : { ...view, shells: { ...shells, tree: resizeShells(shells.tree, action.path, action.frac) } };
    case 'openFile': {
      const { file } = action;
      const open = view.files.open.some((f) => f.path === file.path) ? view.files.open : [...view.files.open, file];
      return { ...reveal(view, 'files'), files: { open, active: file.path } };
    }
    case 'closeFile': {
      const at = view.files.open.findIndex((f) => f.path === action.path);
      const open = view.files.open.filter((f) => f.path !== action.path);
      const active = view.files.active === action.path ? (open[at] ?? open[at - 1])?.path ?? null : view.files.active;
      return { ...view, files: { open, active } };
    }
    case 'openDiff': return { ...reveal(view, 'changes'), diff: action.diff };
    case 'closeDiff': return { ...view, diff: null };
  }
}

/** The Shell tab on screen always has a shell in it. */
const withShell = (view: SessionView): SessionView =>
  (isShown(view, 'shell') && view.shells.tree === null ? addShell(view, 'right') : view);

export const viewReducer = (view: SessionView, action: ViewAction): SessionView => withShell(reduce(view, action));

/** A session's workspace, laid out as `from` says. */
export function viewFor(kind: Tab['kind'], from: Arrangement): SessionView {
  const primary = kind === 'claude' ? 'claude' : 'shell';
  const view: SessionView = {
    ...from,
    primary,
    focus: primary,
    shells: primary === 'shell'
      ? { tree: 0, focused: 0, names: { 0: 'Shell' }, next: 1 }
      : { tree: null, focused: 0, names: {}, next: 1 },
    files: { open: [], active: null },
    diff: null,
  };
  if (from.tab === 'claude' || from.tab === primary || !tabsOf(view).includes(from.tab)) return single(view);
  return withShell({ ...view, focus: focusOf(view) });
}

/** What to remember of a workspace. Recap is left out: opening it may call a
 *  model, so neither a restart nor a new session lands on it. */
export function arrangementOf(view: SessionView): Arrangement {
  const { tab, split, side, frac, order } = view;
  return tab === 'recap' || tab === view.primary ? { tab: 'claude', split: false, side, frac, order } : { tab, split, side, frac, order };
}

/** A saved arrangement, checked: a file edited by hand or written by another
 *  version falls back field by field. Null when there is none. */
export function readArrangement(saved: unknown): Arrangement | null {
  if (!saved || typeof saved !== 'object') return null;
  const s = saved as Partial<Record<keyof Arrangement, unknown>>;
  const known = (t: unknown): t is ViewTab => VIEW_TABS.includes(t as ViewTab);
  const order = [...new Set(Array.isArray(s.order) ? s.order.filter(known) : [])];
  const tab = known(s.tab) && s.tab !== 'recap' ? s.tab : 'claude';
  return {
    tab,
    split: s.split === true && tab !== 'claude',
    side: s.side === 'left' || s.side === 'bottom' ? s.side : 'right',
    frac: typeof s.frac === 'number' && Number.isFinite(s.frac) ? clampFrac(s.frac) : 0.5,
    order: [...order, ...VIEW_TABS.filter((t) => !order.includes(t))],
  };
}

const LAST_KEY = 'tmt.lastArrangement';

/** The arrangement last used, for the next new session. Per machine, like the
 *  last agent picked (lib/agents.ts). */
export function loadLastArrangement(): Arrangement {
  try { return readArrangement(JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null')) ?? DEFAULT_ARRANGEMENT; } catch { return DEFAULT_ARRANGEMENT; }
}
export function saveLastArrangement(a: Arrangement): void {
  try { localStorage.setItem(LAST_KEY, JSON.stringify(a)); } catch { /* storage disabled: this run only */ }
}
