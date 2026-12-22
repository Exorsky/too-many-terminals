import { beforeEach, describe, expect, it } from 'vitest';
import {
  arrangementOf, DEFAULT_ARRANGEMENT, loadLastArrangement, onScreen, readArrangement, saveLastArrangement, tabsOf,
  viewFor, viewReducer, viewRect, VIEW_TABS, type SessionView, type ViewAction,
} from './session-view';
import { shellsIn } from './shell-tree';

const claude = () => viewFor('claude', DEFAULT_ARRANGEMENT);
const run = (view: SessionView, ...actions: ViewAction[]) => actions.reduce(viewReducer, view);

describe('one view or two', () => {
  it('starts with Claude alone', () => {
    expect(onScreen(claude())).toEqual(['claude']);
  });

  it('a click shows a view at full width', () => {
    const v = run(claude(), { type: 'show', tab: 'transcript' });
    expect(onScreen(v)).toEqual(['transcript']);
    expect(viewRect(v, 'transcript')).toEqual({ left: 0, top: 0, width: 1, height: 1 });
  });

  it('⌥-click opens it beside Claude, which keeps the keyboard', () => {
    const v = run(claude(), { type: 'beside', tab: 'transcript' });
    expect(onScreen(v)).toEqual(['claude', 'transcript']);
    expect(v.focus).toBe('claude');
    // A shell is there to be typed in.
    expect(run(claude(), { type: 'beside', tab: 'shell' }).focus).toBe('shell');
  });

  it('with two up, a click replaces the view that is not Claude', () => {
    const v = run(claude(), { type: 'beside', tab: 'shell' }, { type: 'show', tab: 'changes' });
    expect(onScreen(v)).toEqual(['claude', 'changes']);
    expect(v.focus).toBe('claude');
  });

  it('with two up, the Claude tab focuses it and changes nothing else', () => {
    const two = run(claude(), { type: 'beside', tab: 'shell' });
    const v = run(two, { type: 'show', tab: 'claude' });
    expect(onScreen(v)).toEqual(['claude', 'shell']);
    expect(v.focus).toBe('claude');
  });

  it('⌥-click on Claude puts it beside the view that is up', () => {
    const v = run(claude(), { type: 'show', tab: 'files' }, { type: 'beside', tab: 'claude' });
    expect(onScreen(v)).toEqual(['claude', 'files']);
    expect(run(claude(), { type: 'beside', tab: 'claude' }).split).toBe(false);
  });

  it('the × leaves Claude', () => {
    expect(onScreen(run(claude(), { type: 'beside', tab: 'files' }, { type: 'single' }))).toEqual(['claude']);
  });

  it('a shortcut opens a view and puts it away again', () => {
    const v = run(claude(), { type: 'toggle', tab: 'details' });
    expect(onScreen(v)).toEqual(['details']);
    expect(onScreen(run(v, { type: 'toggle', tab: 'details' }))).toEqual(['claude']);
  });

  it('the split size is clamped', () => {
    const v = run(claude(), { type: 'beside', tab: 'files' }, { type: 'resize', frac: 0.99 });
    expect(viewRect(v, 'claude').width).toBeCloseTo(0.15);
  });
});

describe('dropping a tab', () => {
  it.each([
    ['left', { left: 0, top: 0, width: 0.3, height: 1 }, { left: 0.3, top: 0, width: 0.7, height: 1 }],
    ['right', { left: 0.7, top: 0, width: 0.3, height: 1 }, { left: 0, top: 0, width: 0.7, height: 1 }],
    ['bottom', { left: 0, top: 0.7, width: 1, height: 0.3 }, { left: 0, top: 0, width: 1, height: 0.7 }],
  ] as const)('on the %s puts it there, and Claude takes the rest', (side, view, rest) => {
    const v = run(claude(), { type: 'resize', frac: 0.3 }, { type: 'place', tab: 'files', side });
    const near = (r: object, want: object) => Object.entries(want).forEach(([k, n]) => expect((r as Record<string, number>)[k]).toBeCloseTo(n));
    near(viewRect(v, 'files'), view);
    near(viewRect(v, 'claude'), rest);
  });

  it('Claude dropped on the left sits left of the view that is up', () => {
    const files = run(claude(), { type: 'show', tab: 'files' });
    expect(viewRect(run(files, { type: 'place', tab: 'claude', side: 'left' }), 'claude').left).toBe(0);
    expect(viewRect(run(files, { type: 'place', tab: 'claude', side: 'right' }), 'claude').left).toBe(0.5);
    expect(run(files, { type: 'place', tab: 'claude', side: 'bottom' })).toBe(files);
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
    expect(shellsIn(v.shells.tree)).toEqual([1]);
    const back = run(v, { type: 'show', tab: 'files' }, { type: 'newShell', edge: 'bottom' });
    expect(onScreen(back)).toEqual(['shell']);
    expect(shellsIn(back.shells.tree)).toEqual([1, 2]);
  });

  it('opening the tab starts one, and never a second', () => {
    const v = run(claude(), { type: 'show', tab: 'shell' }, { type: 'show', tab: 'claude' }, { type: 'show', tab: 'shell' });
    expect(shellsIn(v.shells.tree)).toEqual([1]);
  });

  it('a new shell never takes a closed one\'s number, but may take its name', () => {
    const v = run(claude(), { type: 'newShell', edge: 'right' }, { type: 'newShell', edge: 'right' }, { type: 'closeShell', n: 1 }, { type: 'newShell', edge: 'right' });
    expect(shellsIn(v.shells.tree)).toEqual([2, 3]);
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
    expect(shellsIn(v.shells.tree)).toEqual([0]);
  });

  it('takes an arrangement only as far as it has the tabs', () => {
    expect(onScreen(viewFor('shell', { ...DEFAULT_ARRANGEMENT, tab: 'transcript', split: true }))).toEqual(['shell']);
    expect(onScreen(viewFor('shell', { ...DEFAULT_ARRANGEMENT, tab: 'shell', split: true }))).toEqual(['shell']);
    expect(onScreen(viewFor('shell', { ...DEFAULT_ARRANGEMENT, tab: 'files', split: true }))).toEqual(['shell', 'files']);
  });
});

describe('what is remembered', () => {
  beforeEach(() => localStorage.clear());

  it('an arrangement round-trips', () => {
    const v = run(claude(), { type: 'place', tab: 'changes', side: 'bottom' }, { type: 'resize', frac: 0.4 }, { type: 'reorder', tab: 'files', before: 'claude' });
    const saved = readArrangement(JSON.parse(JSON.stringify(arrangementOf(v))))!;
    expect(arrangementOf(viewFor('claude', saved))).toEqual(arrangementOf(v));
  });

  it('never Recap: opening it may call a model', () => {
    for (const type of ['show', 'beside'] as const) {
      expect(arrangementOf(run(claude(), { type, tab: 'recap' }))).toMatchObject({ tab: 'claude', split: false });
    }
    expect(readArrangement({ tab: 'recap', split: true })).toMatchObject({ tab: 'claude', split: false });
  });

  it('a missing or broken one falls back, field by field', () => {
    expect(readArrangement(undefined)).toBeNull();
    expect(readArrangement('x')).toBeNull();
    expect(readArrangement({ tab: 'nope', split: true, side: 'top', frac: 'wide', order: ['files', 'files', 'x'] })).toEqual({
      tab: 'claude', split: false, side: 'right', frac: 0.5,
      order: ['files', 'claude', 'transcript', 'shell', 'changes', 'recap', 'details'],
    });
  });

  it('the last used one is kept for the next session, and the very first is Claude alone', () => {
    expect(loadLastArrangement()).toEqual(DEFAULT_ARRANGEMENT);
    const last = arrangementOf(run(claude(), { type: 'beside', tab: 'transcript' }));
    saveLastArrangement(last);
    expect(loadLastArrangement()).toEqual(last);
  });
});
