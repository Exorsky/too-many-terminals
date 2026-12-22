import { describe, expect, it } from 'vitest';
import { askDetail, currentView, initialTabsState, tabsReducer, type TabsState } from './tabs';
import { onScreen, type ViewAction } from './session-view';
import { leavesOf } from './split-tree';

const activeTabId = (state: TabsState) => state.current;
const act = (state: TabsState, action: ViewAction) => tabsReducer(state, { type: 'view', action });
/** The views of the session on screen. */
const shown = (state: TabsState) => onScreen(currentView(state)!);
import type { Tab } from '@/types';

function makeTab(id: string, overrides: Partial<Tab> = {}): Tab {
  return {
    id,
    kind: 'shell',
    name: id,
    shellId: 'powershell',
    cwd: 'C:\\Users\\x',
    projectDir: null,
    resumeSessionId: null,
    exited: false,
    status: 'new',
    ...overrides,
  };
}

function stateWith(...ids: string[]): TabsState {
  return ids.reduce(
    (state, id) => tabsReducer(state, { type: 'add', tab: makeTab(id) }),
    initialTabsState,
  );
}

describe('tabsReducer', () => {
  it('autoName names an unnamed session but never replaces a given name', () => {
    let state = tabsReducer(initialTabsState, { type: 'add', tab: makeTab('a', { name: 'Claude' }) });
    state = tabsReducer(state, { type: 'add', tab: makeTab('b', { name: 'ABC-29789 migration' }) });
    state = tabsReducer(state, { type: 'autoName', tabId: 'a', name: 'Fix login' });
    state = tabsReducer(state, { type: 'autoName', tabId: 'b', name: 'Billing move' });
    expect(state.tabs.map((t) => t.name)).toEqual(['Fix login', 'ABC-29789 migration']);
  });

  it('add appends and selects the new session', () => {
    const state = stateWith('a', 'b');
    expect(state.tabs.map((t) => t.id)).toEqual(['a', 'b']);
    expect(activeTabId(state)).toBe('b');
  });

  it('add with select:false leaves the selection alone', () => {
    // How a restored workspace arrives: many sessions, none selected, so a
    // launch opens on Home rather than on whichever was saved last.
    const state = [makeTab('a'), makeTab('b')].reduce(
      (s, tab) => tabsReducer(s, { type: 'add', tab, select: false }),
      initialTabsState,
    );
    expect(state.tabs).toHaveLength(2);
    expect(activeTabId(state)).toBeNull();
  });

  it('closing a session goes back to the one before it', () => {
    let state = stateWith('a', 'b', 'c');
    state = tabsReducer(state, { type: 'select', tabId: 'a' });
    state = tabsReducer(state, { type: 'close', tabId: 'a' });
    expect(state.tabs.map((t) => t.id)).toEqual(['b', 'c']);
    expect(state.views.a).toBeUndefined();
    expect(activeTabId(state)).toBe('c');
  });

  it('closing the last session leaves Home', () => {
    const after = tabsReducer(stateWith('a'), { type: 'close', tabId: 'a' });
    expect(activeTabId(after)).toBeNull();
    expect(currentView(after)).toBeNull();
  });

  it('taking a session off the screen keeps it, its shells and its arrangement', () => {
    let state = act(stateWith('a', 'b'), { type: 'newShell', edge: 'right' });
    state = tabsReducer(state, { type: 'hide', tabId: 'b' });
    expect(activeTabId(state)).toBe('a');
    expect(state.tabs).toHaveLength(2);
    expect(leavesOf(state.views.b.shells.tree)).toEqual([0, 1]);
    expect(activeTabId(tabsReducer(state, { type: 'hide', tabId: 'a' }))).toBeNull();
  });

  it('closing a session that is not on screen changes nothing on screen', () => {
    const state = stateWith('a', 'b');
    const after = tabsReducer(state, { type: 'close', tabId: 'a' });
    expect(activeTabId(after)).toBe('b');
  });

  it('selecting an unknown id is a no-op', () => {
    const state = stateWith('a');
    expect(tabsReducer(state, { type: 'select', tabId: 'nope' })).toBe(state);
  });

  it('selecting a just-finished session clears the mark', () => {
    let state = stateWith('a');
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'working' });
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'idle' });
    expect(state.tabs[0].justFinished).toBe(true);
    state = tabsReducer(state, { type: 'select', tabId: 'a' });
    expect(state.tabs[0].justFinished).toBe(false);
  });

  it('the last background task ending counts as just finished', () => {
    let state = stateWith('a');
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'working' });
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'watching', detail: '1 shell' });
    expect(state.tabs[0].justFinished).toBe(false);
    expect(state.tabs[0].statusDetail).toBe('1 shell');
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'idle' });
    expect(state.tabs[0].justFinished).toBe(true);
    expect(state.tabs[0].statusDetail).toBeUndefined();
  });

  it('a limit keeps its error as the detail', () => {
    let state = stateWith('a');
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'limited', detail: 'API error: rate_limit' });
    expect(state.tabs[0].statusDetail).toBe('API error: rate_limit');
  });

  it('only working -> idle counts as just finished', () => {
    let state = stateWith('a');
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'idle' });
    expect(state.tabs[0].justFinished).toBe(false);
  });

  it('an activity detail is dropped as soon as the session stops working', () => {
    let state = stateWith('a');
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'working', detail: 'editing x.ts' });
    expect(state.tabs[0].statusDetail).toBe('editing x.ts');
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'idle' });
    expect(state.tabs[0].statusDetail).toBeUndefined();
  });

  it('an interrupted turn is marked over until the next status', () => {
    let state = tabsReducer(initialTabsState, { type: 'add', tab: makeTab('c', { kind: 'claude', status: 'working' }) });
    state = tabsReducer(state, { type: 'interrupt', tabId: 'c' });
    expect(state.tabs[0].interrupted).toBe(true);
    state = tabsReducer(state, { type: 'status', tabId: 'c', status: 'working' });
    expect(state.tabs[0].interrupted).toBeFalsy();
  });

  it('an interrupt only moves a working claude session', () => {
    let state = tabsReducer(initialTabsState, { type: 'add', tab: makeTab('c', { kind: 'claude' }) });
    state = tabsReducer(state, { type: 'status', tabId: 'c', status: 'working' });
    state = tabsReducer(state, { type: 'interrupt', tabId: 'c' });
    expect(state.tabs[0].status).toBe('requires_response');

    // A shell session has no Claude status to reinterpret.
    let shell = stateWith('s');
    shell = tabsReducer(shell, { type: 'status', tabId: 's', status: 'working' });
    shell = tabsReducer(shell, { type: 'interrupt', tabId: 's' });
    expect(shell.tabs[0].status).toBe('working');
  });

  it('setProject files a session without touching its working directory', () => {
    // The whole point of the two fields: moving a scratch session into a
    // project must never move the directory a live Claude process is in.
    let state = tabsReducer(initialTabsState, {
      type: 'add',
      tab: makeTab('a', { kind: 'claude', cwd: '/home/u/.tmt/scratch/abc' }),
    });
    state = tabsReducer(state, { type: 'setProject', tabId: 'a', projectDir: '/proj' });
    expect(state.tabs[0].projectDir).toBe('/proj');
    expect(state.tabs[0].cwd).toBe('/home/u/.tmt/scratch/abc');

    state = tabsReducer(state, { type: 'setProject', tabId: 'a', projectDir: null });
    expect(state.tabs[0].projectDir).toBeNull();
    expect(state.tabs[0].cwd).toBe('/home/u/.tmt/scratch/abc');
  });

  it('archiving sleeps the session and takes it off the screen', () => {
    const state = stateWith('a', 'b');
    const after = tabsReducer(state, { type: 'archive', tabId: 'b', archived: true });
    expect(after.tabs[1].archived).toBe(true);
    expect(after.tabs[1].dormant).toBe(true);
    expect(activeTabId(after)).toBe('a');
    // The session itself is still there — archive is not close.
    expect(after.tabs).toHaveLength(2);
  });

  it('unarchiving leaves the selection alone', () => {
    let state = tabsReducer(stateWith('a', 'b'), { type: 'archive', tabId: 'b', archived: true });
    state = tabsReducer(state, { type: 'select', tabId: 'a' });
    state = tabsReducer(state, { type: 'archive', tabId: 'b', archived: false });
    expect(state.tabs[1].archived).toBe(false);
    expect(activeTabId(state)).toBe('a');
  });

  it('sleep and wake flip dormancy without losing the session', () => {
    let state = stateWith('a');
    state = tabsReducer(state, { type: 'sleep', tabId: 'a' });
    expect(state.tabs[0]).toMatchObject({ dormant: true, exited: false });
    state = tabsReducer(state, { type: 'wake', tabId: 'a' });
    expect(state.tabs[0].dormant).toBe(false);
  });
});

describe('each session has its own workspace', () => {
  const add = (state: TabsState, id: string, extra: object = {}) =>
    tabsReducer(state, { type: 'add', tab: makeTab(id, { kind: 'claude' }), ...extra });

  it('the very first starts with Claude alone', () => {
    expect(shown(add(initialTabsState, 'a'))).toEqual(['claude']);
  });

  it('remembers its tab and second view while you are elsewhere', () => {
    let state = add(add(initialTabsState, 'a'), 'b');
    state = act(state, { type: 'beside', tab: 'transcript' });
    state = tabsReducer(state, { type: 'select', tabId: 'a' });
    expect(shown(state)).toEqual(['claude']);
    state = tabsReducer(state, { type: 'select', tabId: 'b' });
    expect(shown(state)).toEqual(['claude', 'transcript']);
  });

  it('a new one starts with the arrangement last used', () => {
    let state = act(add(initialTabsState, 'a'), { type: 'place', tab: 'changes', drop: { at: 'claude', edge: 'left' } });
    state = add(state, 'b');
    expect(shown(state)).toEqual(['changes', 'claude']);
    // Unless Settings says to start with Claude alone.
    expect(shown(add(state, 'c', { fresh: true }))).toEqual(['claude']);
  });

  it('with Shell in it, a new one gets a shell of its own', () => {
    let state = act(add(initialTabsState, 'a'), { type: 'beside', tab: 'shell' });
    state = add(state, 'b');
    expect(shown(state)).toEqual(['claude', 'shell']);
    expect(leavesOf(state.views.b.shells.tree)).toEqual([1]);
  });

  it('a new one never opens on Recap: that may call a model', () => {
    const state = add(act(add(initialTabsState, 'a'), { type: 'beside', tab: 'recap' }), 'b');
    expect(shown(state)).toEqual(['claude']);
  });

  it('a restored one comes back as saved; ones from older files still load', () => {
    let state = add(initialTabsState, 'a', { select: false, view: { tab: 'files', split: true, side: 'bottom', frac: 0.4, order: [] } });
    state = add(state, 'old', { select: false });
    expect(state.current).toBeNull();
    state = tabsReducer(state, { type: 'select', tabId: 'a' });
    expect(shown(state)).toEqual(['claude', 'files']);
    expect(currentView(state)!.tree).toEqual({ dir: 'col', frac: 0.6, a: 'claude', b: 'files' });
    expect(state.views.old).toBeUndefined();
    expect(shown(tabsReducer(state, { type: 'select', tabId: 'old', fresh: true }))).toEqual(['claude']);
  });

  it('with no session on screen a view action does nothing', () => {
    expect(act(initialTabsState, { type: 'show', tab: 'files' })).toBe(initialTabsState);
  });
});

describe('a session other than the one you left', () => {
  const add = (state: TabsState, id: string) => tabsReducer(state, { type: 'add', tab: makeTab(id, { kind: 'claude' }) });

  it('starts with the agent on screen, even if you left the last one without', () => {
    const state = act(add(initialTabsState, 'a'), { type: 'show', tab: 'transcript' });
    expect(shown(state)).toEqual(['transcript']);
    expect(shown(add(state, 'b'))).toEqual(['claude']);
    // The one you left is as you left it.
    expect(shown(tabsReducer(add(state, 'b'), { type: 'select', tabId: 'a' }))).toEqual(['transcript']);
  });

  it('is the one an action names, not the one on screen', () => {
    let state = act(add(initialTabsState, 'a'), { type: 'newShell', edge: 'right' });
    state = act(add(state, 'b'), { type: 'newShell', edge: 'right' });
    const b = state.views.b;
    state = tabsReducer(state, { type: 'view', tabId: 'a', action: { type: 'closeShell', n: 1 } });
    expect(state.views.a.shells.tree).toBeNull();
    expect(state.views.b).toBe(b);
  });
});

describe('what a session is asking', () => {
  it('names the command a permission prompt is about', () => {
    expect(askDetail('Claude needs your permission to use Bash', 'running api jira POST /x'))
      .toBe('Permission · running api jira POST /x');
    expect(askDetail('Claude needs your permission to use Bash', undefined)).toBe('Permission · Bash');
    expect(askDetail('Claude has a question', 'reading a.ts')).toBe('Claude has a question');
    expect(askDetail('  ', 'x')).toBeUndefined();
    expect(askDetail(undefined, 'x')).toBeUndefined();
  });

  it('keeps the ask on the tab while it waits and drops it after', () => {
    let state = tabsReducer(initialTabsState, { type: 'add', tab: makeTab('a', { kind: 'claude' }) });
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'working', detail: 'running git push' });
    state = tabsReducer(state, {
      type: 'status', tabId: 'a', status: 'requires_response', detail: 'Claude needs your permission to use Bash',
    });
    expect(state.tabs[0].statusDetail).toBe('Permission · running git push');
    state = tabsReducer(state, { type: 'status', tabId: 'a', status: 'idle' });
    expect(state.tabs[0].statusDetail).toBeUndefined();
  });
});

describe('writes outside the machine', () => {
  it('counts live writes, then takes the transcript\'s count as the record', () => {
    let state = tabsReducer(initialTabsState, { type: 'add', tab: makeTab('a', { kind: 'claude' }) });
    state = tabsReducer(state, { type: 'write', tabId: 'a' });
    state = tabsReducer(state, { type: 'write', tabId: 'a' });
    expect(state.tabs[0].writes).toBe(2);
    // One of the two was a subagent's (or from before /clear): not in the transcript.
    state = tabsReducer(state, { type: 'writesSeen', tabId: 'a', count: 1 });
    expect(state.tabs[0].writes).toBe(1);
    state = tabsReducer(state, { type: 'writesSeen', tabId: 'a', count: 5 });
    expect(state.tabs[0].writes).toBe(5);
  });
});
