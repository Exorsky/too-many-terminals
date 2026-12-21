import { describe, expect, it } from 'vitest';
import { COLLAPSE_BELOW, DEFAULT_WIDTH, MIN_WIDTH, rightSideOf, rightSideReducer, type RightSides } from './right-side';

const run = (sides: RightSides, action: Parameters<typeof rightSideReducer>[1], defaultOpen = true) =>
  rightSideReducer(sides, action, defaultOpen);

describe('right side', () => {
  it('starts as Settings says, on Recap', () => {
    expect(rightSideOf({}, 'a', true)).toEqual({ tab: 'recap', width: DEFAULT_WIDTH, open: true });
    expect(rightSideOf({}, 'a', false).open).toBe(false);
  });

  it('remembers each session on its own', () => {
    let s = run({}, { type: 'show', id: 'a', tab: 'files' });
    s = run(s, { type: 'toggle', id: 'b' });
    expect(s.a).toMatchObject({ tab: 'files', open: true });
    expect(s.b).toMatchObject({ tab: 'recap', open: false });
  });

  it('an entry point opens its tab, and folds the side when that tab is in front', () => {
    let s = run({}, { type: 'toggleTab', id: 'a', tab: 'details' }, false);
    expect(s.a).toMatchObject({ tab: 'details', open: true });
    s = run(s, { type: 'toggleTab', id: 'a', tab: 'transcript' });
    expect(s.a).toMatchObject({ tab: 'transcript', open: true });
    s = run(s, { type: 'toggleTab', id: 'a', tab: 'transcript' });
    expect(s.a).toMatchObject({ tab: 'transcript', open: false });
  });

  it('clamps the width between the minimum and the room left', () => {
    let s = run({}, { type: 'resize', id: 'a', width: 200, max: 900 });
    expect(s.a.width).toBe(MIN_WIDTH);
    s = run(s, { type: 'resize', id: 'a', width: 2000, max: 900 });
    expect(s.a.width).toBe(900);
    // A window too narrow for both still gives the side its minimum.
    s = run(s, { type: 'resize', id: 'a', width: 500, max: 100 });
    expect(s.a.width).toBe(MIN_WIDTH);
  });

  it('a seam dragged to the edge folds the side and keeps its width for the way back', () => {
    let s = run({}, { type: 'resize', id: 'a', width: 500, max: 900 });
    s = run(s, { type: 'resize', id: 'a', width: COLLAPSE_BELOW - 1, max: 900 });
    expect(s.a).toMatchObject({ open: false, width: 500 });
    s = run(s, { type: 'toggle', id: 'a' });
    expect(s.a).toMatchObject({ open: true, width: 500 });
  });

  it('dragging out of the collapsed edge opens it', () => {
    const s = run({}, { type: 'resize', id: 'a', width: 360, max: 900 }, false);
    expect(s.a).toMatchObject({ open: true, width: 360 });
  });

  it('picking a tab in the strip leaves a folded side folded (the hover look stays a look)', () => {
    const s = run({}, { type: 'select', id: 'a', tab: 'files' }, false);
    expect(s.a).toMatchObject({ tab: 'files', open: false });
  });

  it('forgets a closed session', () => {
    const s = run({}, { type: 'toggle', id: 'a' });
    expect(run(s, { type: 'forget', id: 'a' })).toEqual({});
  });
});
