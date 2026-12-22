/** Things sharing a box: a tree of two-way splits, the model iTerm2 and tmux
 *  use. A session's views share its workspace this way (leaves are tab names),
 *  and its shells share the Shell tab (leaves are shell numbers).
 *
 *  Pure algebra; rects are fractions of the box, so a renderer can place the
 *  leaves flat and keyed: rearranging them never remounts a terminal. */
export type Edge = 'left' | 'right' | 'top' | 'bottom';
export const EDGES: readonly Edge[] = ['left', 'right', 'top', 'bottom'];

export interface Rect { left: number; top: number; width: number; height: number }
export interface Size { width: number; height: number }

type Leaf = string | number;
export type SplitTree<T extends Leaf> = T | { dir: 'row' | 'col'; frac: number; a: SplitTree<T>; b: SplitTree<T> };

/** A split's own line: `path` leads to its node ('a'/'b' per level). */
export interface SplitSeam { path: string; dir: 'row' | 'col'; frac: number; within: Rect }

const WHOLE: Rect = { left: 0, top: 0, width: 1, height: 1 };
const MIN_FRAC = 0.15;
export const clampFrac = (f: number) => Math.min(1 - MIN_FRAC, Math.max(MIN_FRAC, f));

/** The two halves a line at `frac` cuts a rect into. */
function cut(r: Rect, dir: 'row' | 'col', frac: number): [Rect, Rect] {
  return dir === 'row'
    ? [{ ...r, width: r.width * frac }, { ...r, left: r.left + r.width * frac, width: r.width * (1 - frac) }]
    : [{ ...r, height: r.height * frac }, { ...r, top: r.top + r.height * frac, height: r.height * (1 - frac) }];
}

export function layoutOf<T extends Leaf>(tree: SplitTree<T> | null, within: Rect = WHOLE, path = ''): { leaves: { id: T; rect: Rect }[]; seams: SplitSeam[] } {
  if (tree === null) return { leaves: [], seams: [] };
  if (typeof tree !== 'object') return { leaves: [{ id: tree, rect: within }], seams: [] };
  const [ra, rb] = cut(within, tree.dir, tree.frac);
  const a = layoutOf(tree.a, ra, `${path}a`);
  const b = layoutOf(tree.b, rb, `${path}b`);
  return {
    leaves: [...a.leaves, ...b.leaves],
    seams: [{ path, dir: tree.dir, frac: tree.frac, within }, ...a.seams, ...b.seams],
  };
}

export const leavesOf = <T extends Leaf>(tree: SplitTree<T> | null): T[] => layoutOf(tree).leaves.map((l) => l.id);
export const rectOf = <T extends Leaf>(tree: SplitTree<T> | null, id: T): Rect | undefined =>
  layoutOf(tree).leaves.find((l) => l.id === id)?.rect;

/** Swap leaves, or drop them (null): the other side of a dropped one's split
 *  gets its room. */
export function mapLeaves<T extends Leaf>(tree: SplitTree<T>, f: (id: T) => T | null): SplitTree<T> | null {
  if (typeof tree !== 'object') return f(tree);
  const a = mapLeaves(tree.a, f);
  const b = mapLeaves(tree.b, f);
  return a === null ? b : b === null ? a : { ...tree, a, b };
}

export const removeLeaf = <T extends Leaf>(tree: SplitTree<T> | null, id: T) =>
  (tree === null ? null : mapLeaves(tree, (l) => (l === id ? null : l)));

/** Put `id` on `edge` of `target`, taking half its room. No target: on the
 *  edge of the whole box, a full-width row or a full-height column. */
export function splitAt<T extends Leaf>(tree: SplitTree<T>, target: T | null, edge: Edge, id: T): SplitTree<T> {
  if (target === null || tree === target) {
    const first = edge === 'left' || edge === 'top';
    return { dir: edge === 'left' || edge === 'right' ? 'row' : 'col', frac: 0.5, a: first ? id : tree, b: first ? tree : id };
  }
  if (typeof tree !== 'object') return tree;
  return { ...tree, a: splitAt(tree.a, target, edge, id), b: splitAt(tree.b, target, edge, id) };
}

/** Drag a leaf onto another's edge. Onto itself, nothing happens. */
export function moveLeaf<T extends Leaf>(tree: SplitTree<T>, id: T, target: T, edge: Edge): SplitTree<T> {
  if (id === target) return tree;
  const rest = removeLeaf(tree, id);
  return rest === null ? tree : splitAt(rest, target, edge, id);
}

export function resizeSplit<T extends Leaf>(tree: SplitTree<T>, path: string, frac: number): SplitTree<T> {
  if (typeof tree !== 'object') return tree;
  if (path === '') return { ...tree, frac: clampFrac(frac) };
  return path[0] === 'a'
    ? { ...tree, a: resizeSplit(tree.a, path.slice(1), frac) }
    : { ...tree, b: resizeSplit(tree.b, path.slice(1), frac) };
}

/** The tree with its lines moved just enough that no leaf is under its
 *  minimum, or null when the box can't hold them all. */
export function settle<T extends Leaf>(tree: SplitTree<T>, size: Size, min: (id: T) => Size): SplitTree<T> | null {
  const needs = (t: SplitTree<T>): Size => {
    if (typeof t !== 'object') return min(t);
    const [a, b] = [needs(t.a), needs(t.b)];
    return t.dir === 'row'
      ? { width: a.width + b.width, height: Math.max(a.height, b.height) }
      : { width: Math.max(a.width, b.width), height: a.height + b.height };
  };
  const walk = (t: SplitTree<T>, { width, height }: Size): SplitTree<T> => {
    if (typeof t !== 'object') return t;
    const side = t.dir === 'row' ? 'width' : 'height';
    const length = t.dir === 'row' ? width : height;
    const frac = Math.min(Math.max(t.frac, needs(t.a)[side] / length), 1 - needs(t.b)[side] / length);
    const part = (f: number): Size => (t.dir === 'row' ? { width: width * f, height } : { width, height: height * f });
    return { ...t, frac, a: walk(t.a, part(frac)), b: walk(t.b, part(1 - frac)) };
  };
  const need = needs(tree);
  return need.width > size.width || need.height > size.height ? null : walk(tree, size);
}
