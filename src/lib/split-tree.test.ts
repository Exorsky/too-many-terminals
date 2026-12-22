import { describe, expect, it } from 'vitest';
import { layoutOf, leavesOf, moveLeaf, rectOf as find, removeLeaf, resizeSplit, settle, splitAt, type SplitTree } from './split-tree';

type ShellTree = SplitTree<number>;

const rectOf = (tree: ShellTree, n: number) => find(tree, n)!;
/** 1 on top, 2 and 3 side by side under it. */
const three = splitAt(splitAt(1, 1, 'bottom', 2), 2, 'right', 3);

describe('the split tree', () => {
  it('splits a shell in half on the edge asked for', () => {
    expect(rectOf(splitAt(1, 1, 'right', 2), 2)).toEqual({ left: 0.5, top: 0, width: 0.5, height: 1 });
    expect(rectOf(splitAt(1, 1, 'left', 2), 2)).toEqual({ left: 0, top: 0, width: 0.5, height: 1 });
    expect(rectOf(splitAt(1, 1, 'top', 2), 2)).toEqual({ left: 0, top: 0, width: 1, height: 0.5 });
    expect(rectOf(three, 3)).toEqual({ left: 0.5, top: 0.5, width: 0.5, height: 0.5 });
  });

  it('has no limit of four', () => {
    let tree: ShellTree = 1;
    for (let n = 2; n <= 6; n++) tree = splitAt(tree, n - 1, n % 2 ? 'right' : 'bottom', n);
    expect(leavesOf(tree)).toEqual([1, 2, 3, 4, 5, 6]);
    const area = layoutOf(tree).leaves.reduce((s, { rect }) => s + rect.width * rect.height, 0);
    expect(area).toBeCloseTo(1);
  });

  it('gives a closed shell\'s room to the other side of its split', () => {
    expect(rectOf(removeLeaf(three, 3)!, 2)).toEqual({ left: 0, top: 0.5, width: 1, height: 0.5 });
    expect(removeLeaf(1, 1)).toBeNull();
  });

  it('moves a shell onto another\'s edge without losing any', () => {
    const moved = moveLeaf(three, 3, 1, 'left');
    expect(leavesOf(moved).sort()).toEqual([1, 2, 3]);
    expect(rectOf(moved, 3)).toEqual({ left: 0, top: 0, width: 0.5, height: 0.5 });
    expect(moveLeaf(three, 3, 3, 'left')).toBe(three);
  });

  it('resizes the split a seam belongs to, never to nothing', () => {
    const wider = resizeSplit(three, 'b', 0.7);
    expect(rectOf(wider, 2).width).toBeCloseTo(0.7);
    expect(rectOf(wider, 1)).toEqual(rectOf(three, 1));
    expect(rectOf(resizeSplit(three, '', 0), 1).height).toBeCloseTo(0.15);
  });

  it('with no target takes a side of the whole box', () => {
    expect(rectOf(splitAt(three, null, 'right', 4), 4)).toEqual({ left: 0.5, top: 0, width: 0.5, height: 1 });
    expect(rectOf(splitAt(three, null, 'top', 4), 4)).toEqual({ left: 0, top: 0, width: 1, height: 0.5 });
  });

  it('settles every leaf at its minimum or more, or says it can\'t', () => {
    const min = (n: number) => (n === 1 ? { width: 500, height: 100 } : { width: 200, height: 100 });
    const row = splitAt<number>(1, 1, 'right', 2);
    expect(rectOf(settle(row, { width: 800, height: 400 }, min)!, 1).width).toBeCloseTo(0.625);
    expect(settle(row, { width: 1000, height: 400 }, min)).toEqual(row);
    expect(settle(row, { width: 699, height: 400 }, min)).toBeNull();
    expect(settle(splitAt<number>(row, 2, 'bottom', 3), { width: 800, height: 199 }, min)).toBeNull();
  });
});
