import { beforeEach, describe, expect, it } from 'vitest';
import {
  arrangementOf, DEFAULT_ARRANGEMENT, dropAt, loadLastArrangement, onScreen, readArrangement, saveLastArrangement, tabsOf,
  viewFor, viewReducer, viewRect, VIEW_TABS, type Drop, type SessionView, type ViewAction, type ViewTab,
} from './session-view';
import { leavesOf } from './split-tree';

const claude = () => viewFor('claude', DEFAULT_ARRANGEMENT);
/** A roomy window's content area. */
const SIZE = { width: 1400, height: 800 };
const run = (view: SessionView, ...actions: ViewAction[]) => actions.reduce((v, a) => viewReducer(v, a, SIZE), view);
const place = (tab: ViewTab, at: Drop['at'], edge: Drop['edge']): ViewAction => ({ type: 'place', tab, drop: { at, edge } });
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });

describe('clicks', () => {
  it('starts with Claude alone', () => {
    expect(onScreen(claude())).toEqual(['claude']);
  });

  it('with one view up, a click shows the other at full width', () => {
    const v = run(claude(), { type: 'show', tab: 'transcript' });
    expect(onScreen(v)).toEqual(['transcript']);
    expect(viewRect(v, 'transcript')).toEqual(rect(0, 0, 1, 1));
  });

  it('⌥-click opens it beside Claude, which keeps the keyboard', () => {
    const v = run(claude(), { type: 'beside', tab: 'transcript' });
    expect(onScreen(v)).toEqual(['claude', 'transcript']);
    expect(v.focus).toBe('claude');
    // A shell is there to be typed in.
    expect(run(claude(), { type: 'beside', tab: 'shell' }).focus).toBe('shell');
  });

  it('⌥-click replaces nothing, and takes the reading views\' room before Claude\'s', () => {
    const v = run(claude(), { type: 'beside', tab: 'transcript' }, { type: 'beside', tab: 'files' }, { type: 'beside', tab: 'details' });
    expect(onScreen(v).sort()).toEqual(['claude', 'details', 'files', 'transcript']);
    expect(viewRect(v, 'claude')).toEqual(rect(0, 0, 0.5, 1));
    // Claude itself, off screen, comes back on the left.
    expect(onScreen(run(claude(), { type: 'show', tab: 'files' }, { type: 'beside', tab: 'claude' }))).toEqual(['claude', 'files']);
  });

  it('a tab that is not up replaces the view you were last in, never Claude', () => {
    const three = run(claude(), place('transcript', 'claude', 'right'), place('shell', 'claude', 'bottom'));
    const v = run(three, { type: 'focus', tab: 'transcript' }, { type: 'focus', tab: 'claude' }, { type: 'show', tab: 'files' });
    expect(onScreen(v)).toEqual(['claude', 'shell', 'files']);
    expect(viewRect(v, 'files')).toEqual(viewRect(three, 'transcript'));
    expect(v.focus).toBe('claude');
  });

  it('a tab that is up gets the keyboard and changes nothing else', () => {
    const two = run(claude(), { type: 'beside', tab: 'shell' });
    const v = run(two, { type: 'show', tab: 'claude' });
    expect(v.tree).toEqual(two.tree);
    expect(v.focus).toBe('claude');
    expect(run(v, { type: 'show', tab: 'shell' }).focus).toBe('shell');
  });

  it('× on a view gives its room to the neighbour; on the last one, back to Claude', () => {
    const three = run(claude(), place('transcript', 'claude', 'right'), place('shell', 'claude', 'bottom'));
    const v = run(three, { type: 'hide', tab: 'shell' });
    expect(viewRect(v, 'claude')).toEqual(rect(0, 0, 0.5, 1));
    // Nothing ended.
    expect(leavesOf(v.shells.tree)).toEqual([1]);
    const noClaude = run(three, { type: 'hide', tab: 'claude' });
    expect(viewRect(noClaude, 'shell')).toEqual(rect(0, 0, 0.5, 1));
    expect(onScreen(run(noClaude, { type: 'hide', tab: 'shell' }, { type: 'hide', tab: 'transcript' }))).toEqual(['claude']);
    expect(run(three, { type: 'single' }).tree).toBe('claude');
  });

  it('a shortcut opens a view and puts it away again', () => {
    const v = run(claude(), { type: 'toggle', tab: 'details' });
    expect(onScreen(v)).toEqual(['details']);
    expect(onScreen(run(v, { type: 'toggle', tab: 'details' }))).toEqual(['claude']);
  });
});

describe('dropping a view', () => {
  it('Claude top left, Shell under it, Transcript on the right at full height', () => {
    const want = { claude: rect(0, 0, 0.5, 0.5), shell: rect(0, 0.5, 0.5, 0.5), transcript: rect(0.5, 0, 0.5, 1) };
    for (const v of [
      run(claude(), place('transcript', 'claude', 'right'), place('shell', 'claude', 'bottom')),
      run(claude(), place('shell', 'claude', 'bottom'), place('transcript', null, 'right')),
    ]) {
      for (const [t, r] of Object.entries(want)) expect(viewRect(v, t as ViewTab)).toEqual(r);
    }
  });

  it('or Shell along the whole bottom', () => {
    const v = run(claude(), place('transcript', 'claude', 'right'), place('shell', null, 'bottom'));
    expect(viewRect(v, 'shell')).toEqual(rect(0, 0.5, 1, 0.5));
    expect(viewRect(v, 'claude')).toEqual(rect(0, 0, 0.5, 0.5));
  });

  it('a view already up moves: it is never there twice', () => {
    const v = run(claude(), place('transcript', 'claude', 'right'), place('shell', 'claude', 'bottom'), place('shell', 'transcript', 'top'));
    expect(onScreen(v)).toEqual(['claude', 'shell', 'transcript']);
    expect(viewRect(v, 'claude')).toEqual(rect(0, 0, 0.5, 1));
    // Claude too.
    expect(onScreen(run(v, place('claude', null, 'right')))).toEqual(['shell', 'transcript', 'claude']);
  });

  it('the centre of a view replaces it; Claude\'s takes nothing', () => {
    const two = run(claude(), place('transcript', 'claude', 'right'));
    expect(onScreen(run(two, place('files', 'transcript', 'center')))).toEqual(['claude', 'files']);
    expect(run(two, place('files', 'claude', 'center'))).toBe(two);
    const three = run(two, place('files', 'transcript', 'bottom'));
    expect(onScreen(run(three, place('files', 'transcript', 'center')))).toEqual(['claude', 'files']);
  });

  it('a view has nowhere to go on itself, nor alone', () => {
    const two = run(claude(), place('transcript', 'claude', 'right'));
    expect(run(two, place('transcript', 'transcript', 'left'))).toBe(two);
    expect(viewReducer(claude(), place('claude', null, 'left'), SIZE).tree).toBe('claude');
  });

  it('keeps every view usable: Claude 520px wide, the others 280×140', () => {
    const at = (width: number, height: number, ...actions: ViewAction[]) => actions.reduce((v, a) => viewReducer(v, a, { width, height }), claude());
    const side = place('transcript', 'claude', 'right');
    // Not half and half: Claude keeps its 520.
    expect(viewRect(at(900, 600, side), 'claude')!.width * 900).toBeCloseTo(520);
    // A window too narrow for that: Claude gives, the other has its minimum.
    expect(viewRect(at(700, 600, side), 'transcript')!.width * 700).toBeCloseTo(280);
    expect(onScreen(at(500, 600, side))).toEqual(['claude']);
    // No room for a third column, but there is under the second.
    const third = at(1000, 600, side, place('files', null, 'right'));
    expect(onScreen(third)).toEqual(['claude', 'transcript']);
    expect(onScreen(viewReducer(third, place('files', 'transcript', 'bottom'), { width: 1000, height: 600 }))).toHaveLength(3);
    expect(onScreen(at(1000, 270, place('shell', 'claude', 'bottom')))).toEqual(['claude']);
    // ⌥-click finds the place that fits, or does nothing.
    expect(viewRect(at(500, 600, { type: 'beside', tab: 'files' }), 'files')).toEqual(rect(0, 0.5, 1, 0.5));
    expect(onScreen(at(500, 270, { type: 'beside', tab: 'files' }))).toEqual(['claude']);
  });

  it('a seam stops at the minimum too', () => {
    const v = run(claude(), place('files', 'claude', 'right'), { type: 'resize', path: '', frac: 0.2 });
    expect(viewRect(v, 'claude')!.width * 1400).toBeCloseTo(520);
  });

  it('the pointer says where: near the content\'s edge the whole side, else the view under it', () => {
    const v = run(claude(), place('transcript', 'claude', 'right'));
    expect(dropAt(v, 5, 400, SIZE)).toEqual({ at: null, edge: 'left' });
    expect(dropAt(v, 350, 795, SIZE)).toEqual({ at: null, edge: 'bottom' });
    expect(dropAt(v, 350, 700, SIZE)).toEqual({ at: 'claude', edge: 'bottom' });
    expect(dropAt(v, 660, 400, SIZE)).toEqual({ at: 'claude', edge: 'right' });
    expect(dropAt(v, 740, 400, SIZE)).toEqual({ at: 'transcript', edge: 'left' });
    expect(dropAt(v, 1050, 400, SIZE)).toEqual({ at: 'transcript', edge: 'center' });
  });

  it('along the strip reorders', () => {
    const v = run(claude(), { type: 'reorder', tab: 'recap', before: 'transcript' });
    expect(v.order.slice(0, 3)).toEqual(['claude', 'recap', 'transcript']);
    const last = run(v, { type: 'reorder', tab: 'claude', before: null });
    expect(last.order[last.order.length - 1]).toBe('claude');
    expect([...last.order].sort()).toEqual([...VIEW_TABS].sort());
    expect(run(v, { type: 'reorder', tab: 'files', before: 'files' })).toBe(v);
  });
});

describe('shells', () => {
  it('⌘D from another tab opens Shell with a new shell', () => {
    const v = run(claude(), { type: 'newShell', edge: 'right' });
    expect(onScreen(v)).toEqual(['shell']);
    expect(leavesOf(v.shells.tree)).toEqual([1]);
    const back = run(v, { type: 'show', tab: 'files' }, { type: 'newShell', edge: 'bottom' });
    expect(onScreen(back)).toEqual(['shell']);
    expect(leavesOf(back.shells.tree)).toEqual([1, 2]);
  });

  it('opening the tab starts one, and never a second', () => {
    const v = run(claude(), { type: 'show', tab: 'shell' }, { type: 'show', tab: 'claude' }, { type: 'show', tab: 'shell' });
    expect(leavesOf(v.shells.tree)).toEqual([1]);
  });

  it('a new shell never takes a closed one\'s number, but may take its name', () => {
    const v = run(claude(), { type: 'newShell', edge: 'right' }, { type: 'newShell', edge: 'right' }, { type: 'closeShell', n: 1 }, { type: 'newShell', edge: 'right' });
    expect(leavesOf(v.shells.tree)).toEqual([2, 3]);
    expect(v.shells.names).toEqual({ 2: 'Shell 2', 3: 'Shell' });
  });

  it('renames, and ignores an empty name', () => {
    const v = run(claude(), { type: 'show', tab: 'shell' }, { type: 'renameShell', n: 1, name: ' logs ' }, { type: 'renameShell', n: 1, name: ' ' });
    expect(v.shells.names[1]).toBe('logs');
  });

  it('the last one closed goes back to Claude', () => {
    const v = run(claude(), { type: 'beside', tab: 'shell' }, { type: 'closeShell', n: 1 });
    expect(onScreen(v)).toEqual(['claude']);
    expect(v.shells.tree).toBeNull();
    const three = run(claude(), place('transcript', 'claude', 'right'), place('shell', 'claude', 'bottom'), { type: 'closeShell', n: 1 });
    expect(onScreen(three)).toEqual(['claude', 'transcript']);
  });
});

describe('files and diffs', () => {
  const file = { dir: '/p', path: '/p/a.ts' };

  it('open beside Claude when it is on screen, in place of another view', () => {
    expect(onScreen(run(claude(), { type: 'openFile', file }))).toEqual(['claude', 'files']);
    expect(onScreen(run(claude(), { type: 'show', tab: 'transcript' }, { type: 'openFile', file }))).toEqual(['files']);
    // Its tab already up at full width stays so.
    expect(onScreen(run(claude(), { type: 'show', tab: 'changes' }, { type: 'openDiff', diff: { ...file, commit: null } }))).toEqual(['changes']);
  });

  it('a file is open once; closing it brings its neighbour up', () => {
    const b = { dir: '/p', path: '/p/b.ts' };
    const v = run(claude(), { type: 'openFile', file }, { type: 'openFile', file: b }, { type: 'openFile', file });
    expect(v.files).toEqual({ open: [file, b], active: file.path });
    expect(run(v, { type: 'closeFile', path: file.path }).files).toEqual({ open: [b], active: b.path });
  });
});

describe('a shell session', () => {
  it('has its shells as the main view, and no agent tabs', () => {
    const v = viewFor('shell', DEFAULT_ARRANGEMENT);
    expect(tabsOf(v)).toEqual(['shell', 'changes', 'files', 'details']);
    expect(onScreen(v)).toEqual(['shell']);
    expect(leavesOf(v.shells.tree)).toEqual([0]);
  });

  it('takes an arrangement only as far as it has the tabs', () => {
    const from = (tree: unknown) => onScreen(viewFor('shell', readArrangement({ tree })!));
    expect(from({ dir: 'row', frac: 0.5, a: 'claude', b: 'transcript' })).toEqual(['shell']);
    expect(from({ dir: 'row', frac: 0.5, a: 'claude', b: 'shell' })).toEqual(['shell']);
    expect(from({ dir: 'row', frac: 0.5, a: 'claude', b: 'files' })).toEqual(['shell', 'files']);
    expect(from('transcript')).toEqual(['shell']);
  });

  it('is saved with its shells in Claude\'s place, so either kind can take it', () => {
    const v = run(viewFor('shell', DEFAULT_ARRANGEMENT), place('files', 'shell', 'right'));
    expect(arrangementOf(v).tree).toMatchObject({ a: 'claude', b: 'files' });
  });
});

describe('what is remembered', () => {
  beforeEach(() => localStorage.clear());

  it('an arrangement round-trips', () => {
    const v = run(claude(), place('changes', 'claude', 'bottom'), place('files', null, 'right'), { type: 'resize', path: 'a', frac: 0.4 }, { type: 'reorder', tab: 'files', before: 'claude' });
    const saved = readArrangement(JSON.parse(JSON.stringify(arrangementOf(v))))!;
    expect(arrangementOf(viewFor('claude', saved))).toEqual(arrangementOf(v));
  });

  it('never Recap: opening it may call a model', () => {
    for (const type of ['show', 'beside'] as const) {
      expect(arrangementOf(run(claude(), { type, tab: 'recap' }))).toMatchObject({ tree: 'claude' });
    }
    expect(readArrangement({ tab: 'recap', split: true })).toMatchObject({ tree: 'claude' });
    expect(readArrangement({ tree: { dir: 'row', a: 'claude', b: { dir: 'col', a: 'recap', b: 'files' } } })!.tree)
      .toEqual({ dir: 'row', frac: 0.5, a: 'claude', b: 'files' });
  });

  it.each([
    [{ tab: 'files', split: false, side: 'left', frac: 0.3 }, 'files'],
    [{ tab: 'files', split: true, side: 'left', frac: 0.3 }, { dir: 'row', frac: 0.3, a: 'files', b: 'claude' }],
    [{ tab: 'files', split: true, side: 'right', frac: 0.3 }, { dir: 'row', frac: 0.7, a: 'claude', b: 'files' }],
    [{ tab: 'files', split: true, side: 'bottom', frac: 0.3 }, { dir: 'col', frac: 0.7, a: 'claude', b: 'files' }],
  ])('one saved when there were two views at most still loads: %o', (saved, tree) => {
    expect(readArrangement({ ...saved, order: ['files'] })).toEqual({ tree, order: ['files', ...VIEW_TABS.filter((t) => t !== 'files')] });
  });

  it('a missing or broken one falls back, part by part', () => {
    expect(readArrangement(undefined)).toBeNull();
    expect(readArrangement('x')).toBeNull();
    expect(readArrangement({ tab: 'nope', split: true, side: 'top', frac: 'wide', order: ['files', 'files', 'x'] })).toEqual({
      tree: 'claude',
      order: ['files', 'claude', 'transcript', 'shell', 'changes', 'recap', 'details'],
    });
  });

  it('a broken tree keeps the parts that make sense', () => {
    expect(readArrangement({ tree: { dir: 'x', frac: 9, a: 'claude', b: { a: 'claude', b: { dir: 'col', a: 'files', b: 'nope' } } } })!.tree)
      .toEqual({ dir: 'row', frac: 0.85, a: 'claude', b: 'files' });
    expect(readArrangement({ tree: null })!.tree).toBe('claude');
  });

  it('the last used one is kept for the next session, and the very first is Claude alone', () => {
    expect(loadLastArrangement()).toEqual(DEFAULT_ARRANGEMENT);
    const last = arrangementOf(run(claude(), { type: 'beside', tab: 'transcript' }));
    saveLastArrangement(last);
    expect(loadLastArrangement()).toEqual(last);
  });
});
