/** How a session's shells share its Shell tab: a tree of two-way splits, the
 *  model iTerm2 and tmux use. A leaf is a shell's number.
 *
 *  Pure algebra; rects are fractions of the tab, so the renderer can place the
 *  shells flat and keyed: rearranging them never remounts a terminal. */
export type Edge = 'left' | 'right' | 'top' | 'bottom';

export interface Rect { left: number; top: number; width: number; height: number }

export type ShellTree = number | { dir: 'row' | 'col'; frac: number; a: ShellTree; b: ShellTree };

/** A split's own line: `path` leads to its node ('a'/'b' per level). */
export interface ShellSeam { path: string; dir: 'row' | 'col'; frac: number; within: Rect }

const WHOLE: Rect = { left: 0, top: 0, width: 1, height: 1 };
export const MIN_FRAC = 0.15;
export const clampFrac = (f: number) => Math.min(1 - MIN_FRAC, Math.max(MIN_FRAC, f));

/** The two halves a line at `frac` cuts a rect into. */
export function cut(r: Rect, dir: 'row' | 'col', frac: number): [Rect, Rect] {
  return dir === 'row'
    ? [{ ...r, width: r.width * frac }, { ...r, left: r.left + r.width * frac, width: r.width * (1 - frac) }]
    : [{ ...r, height: r.height * frac }, { ...r, top: r.top + r.height * frac, height: r.height * (1 - frac) }];
}

export function shellLayout(tree: ShellTree | null, within: Rect = WHOLE, path = ''): { shells: { n: number; rect: Rect }[]; seams: ShellSeam[] } {
  if (tree === null) return { shells: [], seams: [] };
  if (typeof tree === 'number') return { shells: [{ n: tree, rect: within }], seams: [] };
  const [ra, rb] = cut(within, tree.dir, tree.frac);
  const a = shellLayout(tree.a, ra, `${path}a`);
  const b = shellLayout(tree.b, rb, `${path}b`);
  return {
    shells: [...a.shells, ...b.shells],
    seams: [{ path, dir: tree.dir, frac: tree.frac, within }, ...a.seams, ...b.seams],
  };
}

export const shellsIn = (tree: ShellTree | null): number[] => shellLayout(tree).shells.map((s) => s.n);

/** Put shell `n` on `edge` of shell `target`, taking half its room. */
export function splitShell(tree: ShellTree, target: number, edge: Edge, n: number): ShellTree {
  if (typeof tree === 'number') {
    if (tree !== target) return tree;
    const first = edge === 'left' || edge === 'top';
    return { dir: edge === 'left' || edge === 'right' ? 'row' : 'col', frac: 0.5, a: first ? n : tree, b: first ? tree : n };
  }
  return { ...tree, a: splitShell(tree.a, target, edge, n), b: splitShell(tree.b, target, edge, n) };
}

/** Take a shell out; the other side of its split gets its room. */
export function removeShell(tree: ShellTree | null, n: number): ShellTree | null {
  if (tree === null || typeof tree === 'number') return tree === n ? null : tree;
  const a = removeShell(tree.a, n);
  const b = removeShell(tree.b, n);
  return a === null ? b : b === null ? a : { ...tree, a, b };
}

/** Drag a shell onto another's edge. Onto itself, nothing happens. */
export function moveShell(tree: ShellTree, n: number, target: number, edge: Edge): ShellTree {
  if (n === target) return tree;
  const rest = removeShell(tree, n);
  return rest === null ? tree : splitShell(rest, target, edge, n);
}

export function resizeShells(tree: ShellTree, path: string, frac: number): ShellTree {
  if (typeof tree === 'number') return tree;
  if (path === '') return { ...tree, frac: clampFrac(frac) };
  return path[0] === 'a'
    ? { ...tree, a: resizeShells(tree.a, path.slice(1), frac) }
    : { ...tree, b: resizeShells(tree.b, path.slice(1), frac) };
}
