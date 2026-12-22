import { describe, expect, it } from 'vitest';
import { moveShell, removeShell, resizeShells, shellLayout, shellsIn, splitShell, type ShellTree } from './shell-tree';

const rectOf = (tree: ShellTree, n: number) => shellLayout(tree).shells.find((s) => s.n === n)!.rect;
/** 1 on top, 2 and 3 side by side under it. */
const three = splitShell(splitShell(1, 1, 'bottom', 2), 2, 'right', 3);

describe('the shell tree', () => {
  it('splits a shell in half on the edge asked for', () => {
    expect(rectOf(splitShell(1, 1, 'right', 2), 2)).toEqual({ left: 0.5, top: 0, width: 0.5, height: 1 });
    expect(rectOf(splitShell(1, 1, 'left', 2), 2)).toEqual({ left: 0, top: 0, width: 0.5, height: 1 });
    expect(rectOf(splitShell(1, 1, 'top', 2), 2)).toEqual({ left: 0, top: 0, width: 1, height: 0.5 });
    expect(rectOf(three, 3)).toEqual({ left: 0.5, top: 0.5, width: 0.5, height: 0.5 });
  });

  it('has no limit of four', () => {
    let tree: ShellTree = 1;
    for (let n = 2; n <= 6; n++) tree = splitShell(tree, n - 1, n % 2 ? 'right' : 'bottom', n);
    expect(shellsIn(tree)).toEqual([1, 2, 3, 4, 5, 6]);
    const area = shellLayout(tree).shells.reduce((s, { rect }) => s + rect.width * rect.height, 0);
    expect(area).toBeCloseTo(1);
  });

  it('gives a closed shell\'s room to the other side of its split', () => {
    expect(rectOf(removeShell(three, 3)!, 2)).toEqual({ left: 0, top: 0.5, width: 1, height: 0.5 });
    expect(removeShell(1, 1)).toBeNull();
  });

  it('moves a shell onto another\'s edge without losing any', () => {
    const moved = moveShell(three, 3, 1, 'left');
    expect(shellsIn(moved).sort()).toEqual([1, 2, 3]);
    expect(rectOf(moved, 3)).toEqual({ left: 0, top: 0, width: 0.5, height: 0.5 });
    expect(moveShell(three, 3, 3, 'left')).toBe(three);
  });

  it('resizes the split a seam belongs to, never to nothing', () => {
    const wider = resizeShells(three, 'b', 0.7);
    expect(rectOf(wider, 2).width).toBeCloseTo(0.7);
    expect(rectOf(wider, 1)).toEqual(rectOf(three, 1));
    expect(rectOf(resizeShells(three, '', 0), 1).height).toBeCloseTo(0.15);
  });
});
