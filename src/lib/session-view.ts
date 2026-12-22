/** What a session's workspace shows: one strip of tabs, and the views they
 *  open sharing the content area as a tree of splits (lib/split-tree.ts).
 *
 *  The agent (Claude; for a shell session, its shells) is the *primary* view:
 *  what is left when nothing else is up, and what a click never replaces.
 *
 *  Pure state, no React. See docs/features/session-workspace.md. */
import type { Tab } from '@/types';
import { nearestEdge } from './dnd';
import {
  clampFrac, EDGES, layoutOf, leavesOf, mapLeaves, moveLeaf, rectOf, removeLeaf, resizeSplit, settle, splitAt,
  type Edge, type Rect, type Size, type SplitTree,
} from './split-tree';

export type ViewTab = 'claude' | 'transcript' | 'shell' | 'changes' | 'files' | 'recap' | 'details';

/** Default strip order. */
export const VIEW_TABS: ViewTab[] = ['claude', 'transcript', 'shell', 'changes', 'files', 'recap', 'details'];

export const VIEW_LABEL: Record<ViewTab, string> = {
  claude: 'Claude', transcript: 'Transcript', shell: 'Shell', changes: 'Changes', files: 'Files', recap: 'Recap', details: 'Details',
};

/** The part that is remembered: across restarts, and for the next session. */
export interface Arrangement {
  /** What is on screen. `claude` stands for the primary, also in a shell session. */
  tree: SplitTree<ViewTab>;
  order: ViewTab[];
}

/** Where a dragged tab lands: on an edge of a view, in place of it, or
 *  (`at: null`) along an edge of the whole content area. */
export interface Drop { at: ViewTab | null; edge: Edge | 'center' }

export interface OpenFile { dir: string; path: string }
export interface OpenDiff extends OpenFile { commit: string | null }

export interface SessionView extends Arrangement {
  primary: 'claude' | 'shell';
  /** The view that takes your keystrokes. */
  focus: ViewTab;
  /** The view other than the primary you were last in: a click on a tab that
   *  isn't up replaces it. */
  other: ViewTab | null;
  /** `next` only grows: a number names a pty, and a killed one's late exit
   *  must not hit a new shell. Shell 0 is a shell session's own process. */
  shells: { tree: SplitTree<number> | null; focused: number; names: Record<number, string>; next: number };
  files: { open: OpenFile[]; active: string | null };
  diff: OpenDiff | null;
}

export const DEFAULT_ARRANGEMENT: Arrangement = { tree: 'claude', order: VIEW_TABS };

const AGENT_TABS: ViewTab[] = ['claude', 'transcript', 'recap'];

/** The tabs a session has. A shell session has no agent to read back. */
export function tabsOf(view: SessionView): ViewTab[] {
  return view.primary === 'claude' ? view.order : view.order.filter((t) => !AGENT_TABS.includes(t));
}

export const onScreen = (view: SessionView): ViewTab[] => leavesOf(view.tree);
export const isShown = (view: SessionView, tab: ViewTab): boolean => onScreen(view).includes(tab);

/** The box a view on screen fills. */
export const viewRect = (view: SessionView, tab: ViewTab): Rect | undefined => rectOf(view.tree, tab);

const MIN: Size = { width: 280, height: 140 };
/** About 64 columns: narrower, Claude's own UI wraps badly. */
const CLAUDE_WIDTH = 520;

/** The tree with every view at a usable size, or null when it doesn't fit.
 *  With no size (covered, not measured yet) anything goes. */
function fitted(tree: SplitTree<ViewTab>, size?: Size): SplitTree<ViewTab> | null {
  if (!size?.width || !size.height) return tree;
  // A window too narrow for Claude and one more: Claude gives, down to the
  // same minimum as the others.
  const claude = { ...MIN, width: Math.max(MIN.width, Math.min(CLAUDE_WIDTH, size.width - MIN.width)) };
  return settle(tree, size, (t) => (t === 'claude' ? claude : MIN));
}

/** This close to the content's own edge, in px, a drop takes that whole side. */
const OUTER = 20;

/** What a drop at a point of the content area means. */
export function dropAt(view: SessionView, x: number, y: number, size: Size): Drop | null {
  const far: Record<Edge, number> = { left: x, right: size.width - x, top: y, bottom: size.height - y };
  const edge = EDGES.reduce((best, e) => (far[e] < far[best] ? e : best));
  if (far[edge] < OUTER) return { at: null, edge };
  for (const { id, rect } of layoutOf(view.tree).leaves) {
    const box = { left: rect.left * size.width, top: rect.top * size.height, width: rect.width * size.width, height: rect.height * size.height };
    const [u, v] = [(x - box.left) / box.width, (y - box.top) / box.height];
    if (u < 0 || u > 1 || v < 0 || v > 1) continue;
    const middle = Math.min(u, 1 - u, v, 1 - v) > 0.3;
    return { at: id, edge: middle ? 'center' : nearestEdge({ clientX: x, clientY: y }, box, EDGES) };
  }
  return null;
}

export type ViewAction =
  /** A click on a tab: the keyboard goes there if it's up, else it opens in
   *  place of the view you were last in (never the primary, unless alone). */
  | { type: 'show'; tab: ViewTab }
  /** ⌥-click: opens it where there is room, replacing nothing. */
  | { type: 'beside'; tab: ViewTab }
  /** A tab or a view's header dropped on the content, or the tab's menu. */
  | { type: 'place'; tab: ViewTab; drop: Drop }
  /** × on a view: its neighbour takes the room. Nothing ends. */
  | { type: 'hide'; tab: ViewTab }
  /** A shortcut that opens a view, and pressed again puts it away. */
  | { type: 'toggle'; tab: ViewTab }
  /** The × at the strip's end: back to the primary alone. */
  | { type: 'single' }
  | { type: 'resize'; path: string; frac: number }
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

/** The view with `tab` just put on screen. While the primary is up the
 *  keyboard stays with it: you read and keep typing. A shell is there to be
 *  typed in. */
function opened(view: SessionView, tree: SplitTree<ViewTab>, tab: ViewTab): SessionView {
  const keep = tab !== 'shell' && leavesOf(tree).includes(view.primary);
  return { ...focusOn(view, tab), tree, focus: keep ? view.primary : tab };
}

const focusOn = (view: SessionView, tab: ViewTab): SessionView =>
  ({ ...view, focus: tab, other: tab === view.primary ? view.other : tab });

/** The views but the primary, the one you were last in first. */
function others(view: SessionView): ViewTab[] {
  const rest = onScreen(view).filter((t) => t !== view.primary);
  return view.other && rest.includes(view.other) ? [view.other, ...rest.filter((t) => t !== view.other)] : rest.reverse();
}

function show(view: SessionView, tab: ViewTab, size?: Size): SessionView {
  if (isShown(view, tab)) return focusOn(view, tab);
  const at = others(view)[0] ?? view.primary;
  const tree = mapLeaves(view.tree, (t) => (t === at ? tab : t))!;
  return opened(view, fitted(tree, size) ?? tree, tab);
}

function place(view: SessionView, tab: ViewTab, { at, edge }: Drop, size?: Size): SessionView {
  const rest = removeLeaf(view.tree, tab);
  if (rest === null || at === tab || (at !== null && !isShown(view, at))) return view;
  if (edge === 'center') {
    if (at === null || at === view.primary) return view;
    // It takes the room the other had, so there is nothing to refuse.
    const tree = mapLeaves(rest, (t) => (t === at ? tab : t))!;
    return opened(view, fitted(tree, size) ?? tree, tab);
  }
  const tree = fitted(splitAt(rest, at, edge, tab), size);
  return tree === null ? view : opened(view, tree, tab);
}

/** Beside what is up, sharing the reading views' room before the agent's, and
 *  cutting the longer side. The first place that fits, or none. */
function beside(view: SessionView, tab: ViewTab, size?: Size): SessionView {
  if (isShown(view, tab)) return focusOn(view, tab);
  for (const at of [...others(view), ...(isShown(view, view.primary) ? [view.primary] : []), null]) {
    const r = at === null ? undefined : viewRect(view, at);
    const wide = !r || at === view.primary || r.width * (size?.width || 1) > r.height * (size?.height || 1);
    const side: Edge = tab === view.primary ? 'left' : 'right';
    for (const edge of wide ? [side, 'bottom'] as const : ['bottom', side] as const) {
      const next = place(view, tab, { at, edge }, size);
      if (next !== view) return next;
    }
  }
  return view;
}

function hide(view: SessionView, tab: ViewTab): SessionView {
  if (!isShown(view, tab)) return view;
  const tree = removeLeaf(view.tree, tab) ?? view.primary;
  const left = leavesOf(tree);
  const focus = left.includes(view.focus) ? view.focus : left.includes(view.primary) ? view.primary : left[0];
  return { ...view, tree, focus };
}

const single = (view: SessionView): SessionView => ({ ...view, tree: view.primary, focus: view.primary });

/** A file or diff picked anywhere: its tab comes up, but not over an agent
 *  you are looking at. */
function reveal(view: SessionView, tab: ViewTab, size?: Size): SessionView {
  if (isShown(view, tab)) return view;
  const next = others(view).length ? view : beside(view, tab, size);
  return next === view ? show(view, tab, size) : next;
}

function addShell(view: SessionView, edge: Edge): SessionView {
  const { tree, focused, names, next: n } = view.shells;
  const taken = Object.values(names);
  let name = 'Shell';
  for (let i = 2; taken.includes(name); i++) name = `Shell ${i}`;
  const at = leavesOf(tree);
  return {
    ...view,
    shells: {
      tree: tree === null ? n : splitAt(tree, at.includes(focused) ? focused : at[0], edge, n),
      focused: n, names: { ...names, [n]: name }, next: n + 1,
    },
  };
}

function reduce(view: SessionView, action: ViewAction, size?: Size): SessionView {
  const { shells } = view;
  switch (action.type) {
    case 'show': return show(view, action.tab, size);
    case 'beside': return beside(view, action.tab, size);
    case 'place': return place(view, action.tab, action.drop, size);
    case 'hide': return hide(view, action.tab);
    case 'toggle': return isShown(view, action.tab) ? hide(view, action.tab) : show(view, action.tab, size);
    case 'single': return single(view);
    case 'resize': {
      const tree = resizeSplit(view.tree, action.path, action.frac);
      return { ...view, tree: fitted(tree, size) ?? tree };
    }
    case 'reorder': {
      if (action.tab === action.before) return view;
      const order = view.order.filter((t) => t !== action.tab);
      order.splice(action.before ? order.indexOf(action.before) : order.length, 0, action.tab);
      return { ...view, order };
    }
    case 'focus': return view.focus === action.tab ? view : focusOn(view, action.tab);
    case 'newShell': return addShell(show(view, 'shell', size), action.edge);
    case 'moveShell':
      if (shells.tree === null) return view;
      return { ...view, focus: 'shell', shells: { ...shells, tree: moveLeaf(shells.tree, action.n, action.target, action.edge), focused: action.n } };
    case 'closeShell': {
      const tree = removeLeaf(shells.tree, action.n);
      const { [action.n]: _gone, ...names } = shells.names;
      const next = { ...view, shells: { ...shells, tree, names, focused: shells.focused === action.n ? leavesOf(tree)[0] ?? 0 : shells.focused } };
      // The last one gone, the tab has nothing to show.
      return tree === null ? hide(next, 'shell') : next;
    }
    case 'renameShell': {
      const name = action.name.trim();
      return name ? { ...view, shells: { ...shells, names: { ...shells.names, [action.n]: name } } } : view;
    }
    case 'focusShell':
      return view.focus === 'shell' && shells.focused === action.n ? view : { ...focusOn(view, 'shell'), shells: { ...shells, focused: action.n } };
    case 'resizeShells':
      return shells.tree === null ? view : { ...view, shells: { ...shells, tree: resizeSplit(shells.tree, action.path, action.frac) } };
    case 'openFile': {
      const { file } = action;
      const open = view.files.open.some((f) => f.path === file.path) ? view.files.open : [...view.files.open, file];
      return { ...reveal(view, 'files', size), files: { open, active: file.path } };
    }
    case 'closeFile': {
      const at = view.files.open.findIndex((f) => f.path === action.path);
      const open = view.files.open.filter((f) => f.path !== action.path);
      const active = view.files.active === action.path ? (open[at] ?? open[at - 1])?.path ?? null : view.files.active;
      return { ...view, files: { open, active } };
    }
    case 'openDiff': return { ...reveal(view, 'changes', size), diff: action.diff };
    case 'closeDiff': return { ...view, diff: null };
  }
}

/** The Shell tab on screen always has a shell in it. */
const withShell = (view: SessionView): SessionView =>
  (isShown(view, 'shell') && view.shells.tree === null ? addShell(view, 'right') : view);

/** `size` is the content area's, in px: what fits depends on it. The same
 *  view back means the action does nothing, which is how a drop is refused. */
export const viewReducer = (view: SessionView, action: ViewAction, size?: Size): SessionView => withShell(reduce(view, action, size));

/** A session's workspace, laid out as `from` says. */
export function viewFor(kind: Tab['kind'], from: Arrangement): SessionView {
  const primary = kind === 'claude' ? 'claude' : 'shell';
  const tree = (primary === 'claude' ? from.tree : mapLeaves(from.tree, (t) => (
    t === 'claude' ? 'shell' : t === 'shell' || AGENT_TABS.includes(t) ? null : t
  ))) ?? primary;
  const up = leavesOf(tree);
  return withShell({
    tree,
    order: from.order,
    primary,
    focus: up.includes(primary) ? primary : up[0],
    other: null,
    shells: primary === 'shell'
      ? { tree: 0, focused: 0, names: { 0: 'Shell' }, next: 1 }
      : { tree: null, focused: 0, names: {}, next: 1 },
    files: { open: [], active: null },
    diff: null,
  });
}

/** What to remember of a workspace. Recap is left out: opening it may call a
 *  model, so neither a restart nor a new session lands on it. */
export function arrangementOf(view: SessionView): Arrangement {
  const tree = mapLeaves(view.tree, (t) => (t === 'recap' ? null : t === view.primary ? 'claude' : t));
  return { tree: tree ?? 'claude', order: view.order };
}

const known = (t: unknown): t is ViewTab => VIEW_TABS.includes(t as ViewTab);
const readFrac = (f: unknown) => (typeof f === 'number' && Number.isFinite(f) ? clampFrac(f) : 0.5);

/** A saved tree without what can't be shown: unknown tabs, a tab twice, Recap. */
function readTree(saved: unknown, seen: Set<ViewTab>): SplitTree<ViewTab> | null {
  if (known(saved)) {
    if (saved === 'recap' || seen.has(saved)) return null;
    seen.add(saved);
    return saved;
  }
  if (!saved || typeof saved !== 'object') return null;
  const s = saved as Record<string, unknown>;
  const a = readTree(s.a, seen);
  const b = readTree(s.b, seen);
  return a === null || b === null ? a ?? b : { dir: s.dir === 'col' ? 'col' : 'row', frac: readFrac(s.frac), a, b };
}

/** The shape before views could be more than two: `tab` alone, or on a `side`
 *  of Claude with `frac` of the room. */
function treeOfPair(s: Record<string, unknown>): unknown {
  if (s.split !== true) return s.tab;
  const frac = readFrac(s.frac);
  return s.side === 'left'
    ? { dir: 'row', frac, a: s.tab, b: 'claude' }
    : { dir: s.side === 'bottom' ? 'col' : 'row', frac: 1 - frac, a: 'claude', b: s.tab };
}

/** A saved arrangement, checked: a file edited by hand or written by another
 *  version falls back part by part. Null when there is none. */
export function readArrangement(saved: unknown): Arrangement | null {
  if (!saved || typeof saved !== 'object') return null;
  const s = saved as Record<string, unknown>;
  const order = [...new Set(Array.isArray(s.order) ? s.order.filter(known) : [])];
  return {
    tree: readTree('tree' in s ? s.tree : treeOfPair(s), new Set()) ?? 'claude',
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
