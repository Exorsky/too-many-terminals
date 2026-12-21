import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';


vi.mock('@/lib/ipc', () => {
  const ok = (v: unknown) => vi.fn().mockResolvedValue(v);
  const noop = () => {};
  return {
    listShells: ok([{ id: 'powershell', label: 'PowerShell', command: 'pwsh' }]),
    homeDir: ok('/home/u'),
    loadWorkspace: ok({
      projects: ['/proj'],
      collapsed: false,
      sessionNames: {},
      // As the backend hands them over — already migrated. Turning an older
      // file into this shape is `workspace::migrate`'s job and is tested in
      // Rust; by the time it crosses IPC a null projectDir means the Inbox and
      // nothing else, which is the whole point of the schema version.
      tabs: [
        { id: 'tab-alpha', kind: 'claude', name: 'Alpha', shellId: null, resumeSessionId: 'sess-a', cwd: '/proj', projectDir: '/proj' },
        { id: 'tab-beta', kind: 'claude', name: 'Beta', shellId: null, resumeSessionId: 'sess-b', cwd: '/proj', projectDir: '/proj' },
        { id: 'tab-loose', kind: 'claude', name: 'Loose thought', shellId: null, resumeSessionId: 'sess-c', cwd: '/home/u/.tmt/scratch/aaa', projectDir: null },
      ],
    }),
    saveWorkspace: ok(undefined),
    createScratchDir: vi.fn((id: string) => Promise.resolve(`/home/u/.tmt/scratch/${id}`)),
    loadTasks: ok([]),
    saveTasks: ok(undefined),
    spawnPty: ok(undefined),
    killPty: vi.fn(),
    resizePty: vi.fn(),
    writeToPty: vi.fn(),
    notify: ok(undefined),
    ensureNotificationPermission: ok(true),
    canOpenSystemNotificationSettings: ok(false),
    openSystemNotificationSettings: ok(undefined),
    openDirectory: vi.fn(),
    revealInFileManager: vi.fn(),
    fileManagerName: () => 'Finder',
    openExternal: vi.fn(),
    openInVscode: vi.fn(),
    pickFolder: ok(null),
    importSession: ok(null),
    exportSession: ok(null),
    uninstallHooks: ok(undefined),
    envNames: ok({ vars: [], refused: [], unreadable: false, folderScoped: false }),
    onTabStatus: ok(noop),
    onTabNamed: ok(noop),
    onCliStart: ok(noop),
    onCliRequest: ok(noop),
    providerCalls: ok({ calls: [], spentToday: 0 }),
    providerKeyStatus: ok({ source: null, mask: null, limits: null }),
    localServers: ok([]),
    sessionContexts: ok({}),
    onProviderCall: ok(noop),
    onProviderCallStart: ok(noop),
    cliReply: ok(undefined),
    hasTranscript: ok(true),
    qwenModels: ok({ models: [], defaultId: null }),
    sessionRecap: ok({ recap: null, away: null, turns: 0 }),
    refreshRecap: vi.fn(() => new Promise(() => {})), // never asked: no turns
    onTabWrite: ok(noop),
    getSessionActivity: ok(null),
    onPtyExit: ok(noop),
    onClaudeSessionResolved: ok(noop),
    listDir: ok([]),
    readFile: ok(''),
    writeFile: ok(undefined),
    loadSettings: ok({}),
    saveSettings: ok(undefined),
    jiraMyIssues: ok([]),
    getSessionUsageStats: ok({ available: false, session: null, week: null, fetchedAtMs: null, fromCache: false }),
    getSessionStats: ok([]),
    // Fresh transcripts, so the restored sessions are under Today rather than
    // folded away in an older day.
    listSessions: ok(['sess-a', 'sess-b', 'sess-c'].map((sessionId) => (
      { sessionId, preview: '', lastUsedIso: new Date().toISOString() }))),
    deleteSession: ok(undefined),
    readTranscript: ok([]),
  };
});

vi.mock('@/components/Terminal', () => ({
  default: ({ tabId, isVisible }: { tabId: string; isVisible: boolean }) =>
    <div data-testid={`term-${tabId}`} data-visible={String(isVisible)} />,
}));
vi.mock('@/components/terminalCache', () => ({
  focusTerminal: vi.fn(),
  disposeTerminal: vi.fn(), writeToTerminal: vi.fn(), terminalCache: new Map(), flushPendingWrites: vi.fn(), trimScrollback: vi.fn(),
}));

import * as ipc from '@/lib/ipc';
import { terminalCache } from '@/components/terminalCache';
import { resetTasksForTest } from '@/lib/tasks';
import { settleConfirm } from '@/lib/confirm';
import App from './App';

// A dialog left open by a failing test would hide the next test's whole UI.
afterEach(() => { settleConfirm(false); cleanup(); });
beforeEach(() => {
  vi.clearAllMocks();
  resetTasksForTest();
});

/** Where a session is filed, as its row says it: the project on its second
 *  line, or nothing there for the Inbox. The top level mixes every project, so
 *  the row is the only place this is shown. */
function groupOfRow(row: Element): string {
  return row.querySelector('[data-session-meta]')?.textContent ?? 'Inbox';
}

function sessionRow(name: string): HTMLElement {
  const rows = [...document.querySelectorAll('[data-session-row]')] as HTMLElement[];
  const found = rows.find((r) => r.querySelector('[data-session-name]')?.textContent === name);
  if (!found) throw new Error(`no session row named ${name} (have: ${rows.map((r) => r.textContent).join(', ')})`);
  return found;
}

/** The most recent call to a mocked ipc function. (`Array.prototype.at` is
 *  outside this project's TS lib target.) */
function lastCall<T extends unknown[]>(calls: T[]): T {
  return calls[calls.length - 1];
}

/** Radix opens a menu on pointerdown, so these go through `userEvent` rather
 *  than `fireEvent.click`. See src/tests/setup.ts for the jsdom shim. */
const openMenu = (trigger: HTMLElement) => userEvent.click(trigger);

/** The label of the active view in each pane's header. A lone pane has no
 *  header — the session tab above already names it. */
function activeTabLabels(): string[] {
  return [...document.querySelectorAll('[data-pane-tab][data-active]')]
    .map((n) => n.textContent?.replace(/×$/, '').trim() ?? '');
}

/** The session tabs across the top, in strip order. */
function sessionTabs(): string[] {
  return [...document.querySelectorAll('[data-session-tab-name]')].map((n) => n.textContent ?? '');
}

/** The session tab on screen. */
function currentSessionTab(): string | null {
  return document.querySelector('[data-session-tab][aria-selected="true"] [data-session-tab-name]')?.textContent ?? null;
}

function painted(): string[] {
  return [...document.querySelectorAll('[data-testid^="term-"]')]
    .filter((n) => (n as HTMLElement).dataset.visible === 'true')
    .map((n) => (n as HTMLElement).getAttribute('data-testid')!.replace('term-', ''));
}

/** The right side is up on its Details tab. */
function detailsShown(): boolean {
  const panel = document.querySelector('[data-session-inspector]')?.closest('[role="tabpanel"]') as HTMLElement | null;
  return !!panel && !panel.hidden;
}

async function ready() {
  await waitFor(() => expect(document.querySelectorAll('[data-session-row]').length).toBe(3));
}

describe('information architecture', () => {
  it('restores sessions into the Inbox or their project, never both', async () => {
    render(<App />);
    await ready();
    expect(groupOfRow(sessionRow('Loose thought'))).toBe('Inbox');
    expect(groupOfRow(sessionRow('Alpha'))).toContain('proj');
  });

  it('lists each session once in the sidebar', async () => {
    render(<App />);
    await ready();
    // Every session appears exactly once in the chrome. The old layout had the
    // same session in a rail, a list and a tab strip at the same time.
    const alphas = [...document.querySelectorAll('[data-session-name]')]
      .filter((n) => n.textContent === 'Alpha');
    expect(alphas).toHaveLength(1);
  });

  it('opens a restored project session and paints its terminal', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));
    expect(currentSessionTab()).toBe('Alpha');
    // One pane showing one thing needs no header of its own.
    expect(activeTabLabels()).toEqual([]);
  });

  it('opens sessions as tabs, newest at the left', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    fireEvent.click(sessionRow('Beta'));
    await waitFor(() => expect(sessionTabs()).toEqual(['Beta', 'Alpha']));
    // Opening one that's already there doesn't shuffle the strip.
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(currentSessionTab()).toBe('Alpha'));
    expect(sessionTabs()).toEqual(['Beta', 'Alpha']);
  });

  it('closing a tab keeps the session running in the sidebar', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(sessionTabs()).toEqual(['Alpha']));
    await userEvent.click(screen.getByLabelText('Close tab Alpha'));
    await waitFor(() => expect(sessionTabs()).toEqual([]));
    expect(sessionRow('Alpha')).toBeInTheDocument();
    expect(ipc.killPty).not.toHaveBeenCalled();
  });

  it('opens the right side on Recap; ⌘I moves it to Details, ⌘J folds it and back', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));
    expect(screen.getByRole('tab', { name: 'Recap' })).toHaveAttribute('aria-selected', 'true');
    expect(detailsShown()).toBe(false);

    fireEvent.keyDown(window, { key: 'i', metaKey: true });
    await waitFor(() => expect(detailsShown()).toBe(true));
    expect(screen.getByLabelText('Right side')).toHaveAttribute('aria-pressed', 'true');

    // ⌘I again folds it: Details was already in front.
    fireEvent.keyDown(window, { key: 'i', metaKey: true });
    await waitFor(() => expect(document.querySelector('[data-right-side]')).toBeNull());
    expect(screen.getByLabelText('Show the right side')).toBeInTheDocument();
    expect(screen.getByLabelText('Right side')).toHaveAttribute('aria-pressed', 'false');
    // The terminal kept the screen the whole time.
    expect(painted()).toEqual(['tab-alpha']);

    // jsdom isn't a Mac: there the key is Ctrl+Shift+J (Ctrl+J is the terminal's).
    fireEvent.keyDown(window, { key: 'J', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(detailsShown()).toBe(true));
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    expect(detailsShown()).toBe(true);
  });

  it('each session remembers its own right side', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    fireEvent.click(await screen.findByRole('tab', { name: 'Files' }));
    fireEvent.click(sessionRow('Beta'));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Recap' })).toHaveAttribute('aria-selected', 'true'));
    await userEvent.click(screen.getByLabelText('Right side'));
    await waitFor(() => expect(document.querySelector('[data-right-side]')).toBeNull());
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true'));
    fireEvent.click(sessionRow('Beta'));
    await waitFor(() => expect(document.querySelector('[data-right-side]')).toBeNull());
  });
});

describe('scratch sessions', () => {
  it('⌘N then Enter creates a usable Inbox session with no folder picker', async () => {
    render(<App />);
    await ready();

    fireEvent.keyDown(window, { key: 'n', metaKey: true });
    // The dialog opens on Inbox + Claude, so Enter starts exactly that.
    await screen.findByRole('dialog', { name: 'New session' });
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(ipc.createScratchDir).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(ipc.spawnPty).toHaveBeenCalled());
    expect(ipc.pickFolder).not.toHaveBeenCalled();

    const spawn = vi.mocked(ipc.spawnPty).mock.calls[0][0];
    expect(spawn.kind).toBe('claude');
    expect(spawn.cwd).toMatch(/\.tmt[/\\]scratch[/\\]/);

    // And it lands in the Inbox, selected and ready to type into.
    await waitFor(() => expect(groupOfRow(sessionRow('Claude'))).toBe('Inbox'));
    expect(painted()).toEqual([spawn.tabId]);
  });

  it('moving a scratch session to a project refiles it without respawning', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Loose thought'));
    await waitFor(() => expect(painted()).toEqual(['tab-loose']));
    const spawnsBefore = vi.mocked(ipc.spawnPty).mock.calls.length;

    await openMenu(within(sessionRow('Loose thought')).getByLabelText('Actions for Loose thought'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Move to project…' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'proj' }));

    await waitFor(() => expect(groupOfRow(sessionRow('Loose thought'))).toContain('proj'));
    // The conversation is untouched: same session, same pty, same directory.
    expect(vi.mocked(ipc.spawnPty).mock.calls.length).toBe(spawnsBefore);
    expect(ipc.killPty).not.toHaveBeenCalled();
    expect(painted()).toEqual(['tab-loose']);
  });
});

describe('navigation', () => {
  it('⌘K finds a session by name and opens it', async () => {
    render(<App />);
    await ready();

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const dialog = await screen.findByRole('dialog', { name: 'Jump to a session or project' });
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'beta' } });
    fireEvent.keyDown(within(dialog).getByRole('textbox'), { key: 'Enter' });

    await waitFor(() => expect(painted()).toEqual(['tab-beta']));
  });

  it('⌘K finds a project too, and opens its list', async () => {
    render(<App />);
    await ready();

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const dialog = await screen.findByRole('dialog', { name: 'Jump to a session or project' });
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'proj' } });
    fireEvent.click(dialog.querySelector('[data-palette-project]')!);

    await waitFor(() => expect(document.querySelector('[data-scope-header]')).toHaveTextContent('proj'));
  });

  it('a tab, its sidebar row and the inspector open the same session menu', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    const tab = await waitFor(() => {
      const found = [...document.querySelectorAll('[data-session-tab]')].find((t) => t.textContent?.includes('Alpha'));
      expect(found).toBeTruthy();
      return found!;
    });
    const items = async () => {
      const names = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
      await userEvent.keyboard('{Escape}');
      return names;
    };

    fireEvent.contextMenu(tab);
    const fromTab = await items();
    fireEvent.contextMenu(sessionRow('Alpha'));
    const fromRow = await items();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    await openMenu(screen.getByLabelText('Session actions'));
    const fromInspector = await items();

    expect(fromTab).toContain('Close session');
    expect(fromRow).toEqual(fromTab);
    expect(fromInspector).toEqual(fromTab);
  });

  it('⌘⇧F hides the sidebar and the right side, leaving the terminal', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    fireEvent.keyDown(window, { key: 'i', metaKey: true });
    await waitFor(() => expect(detailsShown()).toBe(true));

    fireEvent.keyDown(window, { key: 'F', metaKey: true, shiftKey: true });

    await waitFor(() => expect(document.querySelectorAll('[data-session-row]').length).toBe(0));
    expect(document.querySelector('[data-session-inspector]')).toBeNull();
    // Still the same live terminal, still saying which session you're in —
    // the strip stays, its controls don't.
    expect(painted()).toEqual(['tab-alpha']);
    expect(currentSessionTab()).toBe('Alpha');
    expect(screen.queryByLabelText('Session actions')).toBeNull();
  });

  it('⌘B folds the sidebar away and back', async () => {
    render(<App />);
    await ready();
    fireEvent.keyDown(window, { key: 'b', metaKey: true });
    await waitFor(() => expect(document.querySelectorAll('[data-session-row]').length).toBe(0));
    fireEvent.keyDown(window, { key: 'b', metaKey: true });
    await ready();
  });
});

describe('My issues', () => {
  it('is in the navigation only while Jira is on, and switching Jira off leaves it', async () => {
    const { patchSettings, resetSettingsForTest } = await import('@/lib/settings-store');
    render(<App />);
    await ready();
    const main = () => screen.getByRole('navigation', { name: 'Projects' });
    expect(within(main()).queryByRole('button', { name: /My issues/ })).toBeNull();

    act(() => patchSettings({ jiraEnabled: true, jiraBaseUrl: 'https://jira.example.com', jiraTokenVar: 'JIRA_API_TOKEN' }));
    fireEvent.click(within(main()).getByRole('button', { name: /My issues/ }));
    expect(await screen.findByText('Nothing assigned to you')).toBeInTheDocument();

    act(() => patchSettings({ jiraEnabled: false }));
    await waitFor(() => expect(screen.queryByText('Nothing assigned to you')).toBeNull());
    expect(within(main()).queryByRole('button', { name: /My issues/ })).toBeNull();
    resetSettingsForTest();
  });
});

describe('To-Do', () => {
  async function openTodo() {
    fireEvent.click(screen.getByRole('button', { name: /To-Do/ }));
    return screen.findByRole('heading', { level: 1, name: 'To-Do' });
  }

  it('captures a task with no project and no session', async () => {
    render(<App />);
    await ready();
    await openTodo();

    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    const input = await screen.findByLabelText('New task title');
    fireEvent.change(input, { target: { value: 'Migrate this endpoint later' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(screen.getAllByText('Migrate this endpoint later').length).toBeGreaterThan(0));
    expect(ipc.saveTasks).toHaveBeenCalled();
    const saved = lastCall(vi.mocked(ipc.saveTasks).mock.calls)[0] as { projectDir: unknown; sessionIds: unknown }[];
    expect(saved[0].projectDir).toBeNull();
    expect(saved[0].sessionIds).toEqual([]);
  });

  it('puts session actions in the overflow menu, not on the row', async () => {
    render(<App />);
    await ready();
    await openTodo();
    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    const input = await screen.findByLabelText('New task title');
    fireEvent.change(input, { target: { value: 'Investigate 429s' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const row = await waitFor(() => document.querySelector('[data-task-row]') as HTMLElement);
    // The row offers a checkbox and a ⋯ — and no way to launch Claude.
    expect(within(row).queryByText(/Start Claude session/)).toBeNull();
    await openMenu(within(row).getByLabelText('Actions for Investigate 429s'));
    expect(await screen.findByRole('menuitem', { name: 'Start Claude session' })).toBeInTheDocument();
  });

  it('starting Claude from a task creates a linked session and hands it the task', async () => {
    render(<App />);
    await ready();
    await openTodo();
    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    const input = await screen.findByLabelText('New task title');
    fireEvent.change(input, { target: { value: 'Investigate 429s' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const row = await waitFor(() => document.querySelector('[data-task-row]') as HTMLElement);
    await openMenu(within(row).getByLabelText('Actions for Investigate 429s'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Start Claude session' }));

    await waitFor(() => expect(ipc.spawnPty).toHaveBeenCalled());
    const spawn = lastCall(vi.mocked(ipc.spawnPty).mock.calls)[0];
    expect(spawn.cwd).toMatch(/\.tmt[/\\]scratch[/\\]/);

    // Linked and marked in progress — but never completed on our own.
    const saved = lastCall(vi.mocked(ipc.saveTasks).mock.calls)[0] as {
      sessionIds: string[]; inProgress: boolean; done: boolean;
    }[];
    expect(saved[0].sessionIds).toEqual([spawn.tabId]);
    expect(saved[0].inProgress).toBe(true);
    expect(saved[0].done).toBe(false);
  });

  it('completing a task does not touch its session', async () => {
    render(<App />);
    await ready();
    await openTodo();
    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    const input = await screen.findByLabelText('New task title');
    fireEvent.change(input, { target: { value: 'Investigate 429s' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const row = await waitFor(() => document.querySelector('[data-task-row]') as HTMLElement);
    await openMenu(within(row).getByLabelText('Actions for Investigate 429s'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Start Claude session' }));
    await waitFor(() => expect(ipc.spawnPty).toHaveBeenCalled());
    const spawn = lastCall(vi.mocked(ipc.spawnPty).mock.calls)[0];

    fireEvent.click(screen.getByRole('button', { name: /To-Do/ }));
    const done = await waitFor(() => within(
      document.querySelector('[data-task-row]') as HTMLElement,
    ).getByRole('checkbox'));
    fireEvent.click(done);

    await waitFor(() => {
      const saved = lastCall(vi.mocked(ipc.saveTasks).mock.calls)[0] as { done: boolean }[];
      expect(saved[0].done).toBe(true);
    });
    // The session it started is still open and still alive.
    expect(ipc.killPty).not.toHaveBeenCalledWith(spawn.tabId);
  });
});

describe('persistence', () => {
  it('saves every session with the project it is filed under', async () => {
    render(<App />);
    await ready();
    await waitFor(() => expect(ipc.saveWorkspace).toHaveBeenCalled());
    const state = lastCall(vi.mocked(ipc.saveWorkspace).mock.calls)[0];
    expect(state.tabs).toHaveLength(3);
    expect(state.tabs.find((t) => t.name === 'Alpha')?.projectDir).toBe('/proj');
    expect(state.tabs.find((t) => t.name === 'Loose thought')?.projectDir).toBeNull();
    // Ids are written back, so a linked To-Do still resolves next launch.
    expect(state.tabs.map((t) => t.id)).toEqual(['tab-alpha', 'tab-beta', 'tab-loose']);
  });

  it('closing a project keeps its sessions, in the Inbox', async () => {
    render(<App />);
    await ready();
    fireEvent.contextMenu(document.querySelector('[data-rail-project]')!);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove project' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Remove project' }));

    await waitFor(() => expect(groupOfRow(sessionRow('Alpha'))).toBe('Inbox'));
    expect(ipc.killPty).not.toHaveBeenCalled();
  });
});

describe('grouped by day', () => {
  const fresh = (sessionId: string) => ({ sessionId, preview: '', lastUsedIso: new Date().toISOString() });
  // clearAllMocks keeps implementations, so the override below would leak.
  afterEach(() => {
    vi.mocked(ipc.listSessions).mockResolvedValue(['sess-a', 'sess-b', 'sess-c'].map(fresh));
  });

  it('folds a session nobody has touched for days into its day', async () => {
    const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
    vi.mocked(ipc.listSessions).mockResolvedValue([
      fresh('sess-a'), { sessionId: 'sess-b', preview: '', lastUsedIso: old }, fresh('sess-c'),
    ]);
    render(<App />);
    await waitFor(() => expect(() => sessionRow('Beta')).toThrow());
    sessionRow('Alpha');

    await userEvent.click(screen.getByRole('button', { expanded: false, name: /This week/ }));
    expect(sessionRow('Beta')).toBeInTheDocument();
  });

  it('picking a project on the rail shows only its sessions, under its name, with a way back', async () => {
    render(<App />);
    await ready();
    await userEvent.click(document.querySelector('[data-rail-project]')!);

    const header = document.querySelector('[data-scope-header]') as HTMLElement;
    expect(header).toHaveTextContent('proj');
    await waitFor(() => expect(() => sessionRow('Loose thought')).toThrow());
    sessionRow('Alpha');
    sessionRow('Beta');
    // Nothing of this project is on screen yet, so the main area shows the
    // project rather than a terminal from elsewhere.
    expect(screen.getByRole('heading', { name: 'proj' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /All sessions/ }));
    expect(document.querySelector('[data-scope-header]')).toHaveTextContent('All sessions');
    expect(sessionRow('Loose thought')).toBeInTheDocument();
  });

  /** Open the Inbox session, then go into `/proj`: the project page shows over
   *  that session's terminal, which stays mounted underneath. */
  async function projectPageOverTerminal(): Promise<HTMLElement> {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Loose thought'));
    await waitFor(() => expect(painted()).toEqual(['tab-loose']));
    await userEvent.click(document.querySelector('[data-rail-project]')!);
    return screen.getByRole('heading', { name: 'proj' }).closest('main > div') as HTMLElement;
  }

  it('the project page over a live terminal takes clicks: the pane grid is its own stacking context', async () => {
    const home = await projectPageOverTerminal();
    // xterm's link canvas is z-index 2 and terminal-sized. jsdom can't
    // hit-test, so check the guard itself: the grid holding the terminal
    // isolates those z-indexes, and the project page is outside it.
    const grid = document.querySelector('[data-pane-grid]') as HTMLElement;
    expect(grid).toContainElement(screen.getByTestId('term-tab-loose'));
    expect(grid).toHaveClass('isolate');
    expect(grid).not.toContainElement(home);

    await userEvent.click(within(home).getByRole('button', { name: /Alpha/ }));
    await waitFor(() => expect(currentSessionTab()).toBe('Alpha'));
  });

  it('New Claude session on the project page starts one in that project', async () => {
    const home = await projectPageOverTerminal();
    await userEvent.click(within(home).getByRole('button', { name: /New Claude session/ }));
    await waitFor(() => expect(ipc.spawnPty).toHaveBeenCalledWith(expect.objectContaining({ kind: 'claude', cwd: '/proj' })));
  });

  it('⌘N inside a project offers that project first', async () => {
    render(<App />);
    await ready();
    await userEvent.click(document.querySelector('[data-rail-project]')!);
    fireEvent.keyDown(window, { key: 'n', metaKey: true });
    expect(await screen.findByRole('radio', { name: /proj/ })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('destructive actions', () => {
  it('closing a session asks first, and Cancel leaves it running', async () => {
    render(<App />);
    await ready();

    await openMenu(within(sessionRow('Alpha')).getByLabelText('Actions for Alpha'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Close session' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(sessionRow('Alpha')).toBeInTheDocument();
    expect(ipc.killPty).not.toHaveBeenCalled();

    await openMenu(within(sessionRow('Alpha')).getByLabelText('Actions for Alpha'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Close session' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Close session' }));
    await waitFor(() => expect(() => sessionRow('Alpha')).toThrow());
    expect(ipc.killPty).toHaveBeenCalledWith('tab-alpha');
  });
});

describe('archiving', () => {
  it('takes a session out of the list without closing it', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));

    await openMenu(within(sessionRow('Alpha')).getByLabelText('Actions for Alpha'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));

    // Out of Today and into a group of its own, which is folded by default.
    await waitFor(() => expect(groupOfRow(sessionRow('Beta'))).toContain('proj'));
    expect(() => sessionRow('Alpha')).toThrow();
    expect(screen.getByRole('button', { expanded: false, name: /Archived/ })).toBeInTheDocument();

    // Still in the workspace, so it still persists and can come back.
    await waitFor(() => {
      const state = lastCall(vi.mocked(ipc.saveWorkspace).mock.calls)[0];
      expect(state.tabs.find((t) => t.name === 'Alpha')?.archived).toBe(true);
    });
  });
});

describe('resuming from History', () => {
  it('opens the session already in the list instead of adding a duplicate', async () => {
    render(<App />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const rows = await waitFor(() => {
      const found = document.querySelectorAll('[data-library-row]');
      expect(found.length).toBeGreaterThan(0);
      return found;
    });
    const alpha = [...rows].find((r) => r.textContent?.includes('Alpha'))!;
    fireEvent.doubleClick(alpha);

    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));
    expect(document.querySelectorAll('[data-session-row]').length).toBe(3);
    expect(sessionRow('Alpha')).toBeInTheDocument();
  });

  it('respawns an exited session in place rather than focusing its dead terminal', async () => {
    let exit: (tabId: string) => void = () => {};
    vi.mocked(ipc.onPtyExit).mockImplementation((cb) => { exit = cb; return Promise.resolve(() => {}); });
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(vi.mocked(ipc.spawnPty).mock.calls.filter(([o]) => o.tabId === 'tab-alpha')).toHaveLength(1));
    act(() => exit('tab-alpha'));

    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const alpha = await waitFor(() => {
      const row = [...document.querySelectorAll('[data-library-row]')].find((r) => r.textContent?.includes('Alpha'));
      expect(row).toBeDefined();
      return row!;
    });
    fireEvent.doubleClick(alpha);

    await waitFor(() => {
      const spawns = vi.mocked(ipc.spawnPty).mock.calls.filter(([o]) => o.tabId === 'tab-alpha');
      expect(spawns).toHaveLength(2);
      expect(spawns[1][0].resumeSessionId).toBe('sess-a');
    });
    expect(document.querySelectorAll('[data-session-row]').length).toBe(3);
  });

  it('opening an exited session from the sidebar resumes it, rather than showing its last words', async () => {
    let exit: (tabId: string) => void = () => {};
    vi.mocked(ipc.onPtyExit).mockImplementation((cb) => { exit = cb; return Promise.resolve(() => {}); });
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(vi.mocked(ipc.spawnPty).mock.calls.filter(([o]) => o.tabId === 'tab-alpha')).toHaveLength(1));
    act(() => exit('tab-alpha'));

    fireEvent.click(sessionRow('Beta'));
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => {
      const spawns = vi.mocked(ipc.spawnPty).mock.calls.filter(([o]) => o.tabId === 'tab-alpha');
      expect(spawns).toHaveLength(2);
      expect(spawns[1][0].resumeSessionId).toBe('sess-a');
    });
  });

  it('puts a session off screen to sleep from its menu, and it resumes when opened', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(vi.mocked(ipc.spawnPty).mock.calls.filter(([o]) => o.tabId === 'tab-alpha')).toHaveLength(1));
    fireEvent.click(sessionRow('Beta'));

    await openMenu(within(sessionRow('Alpha')).getByLabelText('Actions for Alpha'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Sleep' }));
    expect(ipc.killPty).toHaveBeenCalledWith('tab-alpha');

    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => {
      const spawns = vi.mocked(ipc.spawnPty).mock.calls.filter(([o]) => o.tabId === 'tab-alpha');
      expect(spawns).toHaveLength(2);
      expect(spawns[1][0].resumeSessionId).toBe('sess-a');
    });
  });

  it('leaves a session nobody has written to awake: there is nothing to resume', async () => {
    vi.mocked(ipc.hasTranscript).mockResolvedValueOnce(false);
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(vi.mocked(ipc.spawnPty).mock.calls.filter(([o]) => o.tabId === 'tab-alpha')).toHaveLength(1));
    fireEvent.click(sessionRow('Beta'));

    await openMenu(within(sessionRow('Alpha')).getByLabelText('Actions for Alpha'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Sleep' }));
    await waitFor(() => expect(ipc.hasTranscript).toHaveBeenCalledWith('tab-alpha'));
    expect(ipc.killPty).not.toHaveBeenCalledWith('tab-alpha');
  });

  it('offers no Sleep for the session on screen', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));
    await openMenu(within(sessionRow('Alpha')).getByLabelText('Actions for Alpha'));
    await screen.findByRole('menuitem', { name: 'Edit…' });
    expect(screen.queryByRole('menuitem', { name: 'Sleep' })).toBeNull();
  });

  it('respawns into its existing terminal at that terminal’s size', async () => {
    let exit: (tabId: string) => void = () => {};
    vi.mocked(ipc.onPtyExit).mockImplementation((cb) => { exit = cb; return Promise.resolve(() => {}); });
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(vi.mocked(ipc.spawnPty).mock.calls.filter(([o]) => o.tabId === 'tab-alpha')).toHaveLength(1));
    // A tall window: the cursor ConPTY will ask about sits below row 40.
    terminalCache.set('tab-alpha', { term: { cols: 150, rows: 52 } } as never);
    act(() => exit('tab-alpha'));

    fireEvent.click(sessionRow('Beta'));
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => {
      const spawns = vi.mocked(ipc.spawnPty).mock.calls.filter(([o]) => o.tabId === 'tab-alpha');
      expect(spawns).toHaveLength(2);
      expect(spawns[1][0]).toMatchObject({ cols: 150, rows: 52 });
    });
    terminalCache.delete('tab-alpha');
  });
});

describe('the pane grid', () => {
  function panes() {
    return [...document.querySelectorAll('[data-pane]')] as HTMLElement[];
  }

  it('opens another session beside this one, inside the same tab', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));

    await openMenu(within(sessionRow('Beta')).getByLabelText('Actions for Beta'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Open beside current' }));

    await waitFor(() => expect(panes()).toHaveLength(2));
    expect(painted().sort()).toEqual(['tab-alpha', 'tab-beta']);
    // Its own view is named by tool; the guest by its session.
    expect(activeTabLabels()).toEqual(['Claude', 'Beta']);
    expect(sessionTabs()).toEqual(['Alpha']);
  });

  it('closing a pane leaves its session open and running', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await openMenu(within(sessionRow('Beta')).getByLabelText('Actions for Beta'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Open beside current' }));
    await waitFor(() => expect(panes()).toHaveLength(2));

    await userEvent.click(screen.getByLabelText('Close Beta'));

    await waitFor(() => expect(panes()).toHaveLength(1));
    expect(sessionRow('Beta')).toBeInTheDocument();
    expect(ipc.killPty).not.toHaveBeenCalled();
  });
});

describe('the right side', () => {
  it('sits beside the pane grid, not under it', async () => {
    // The grid is `absolute inset-0`: anything placed inside its box is
    // painted over. The right side shares a row with the grid's box instead.
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));
    const side = await waitFor(() => document.querySelector('[data-right-side]') as HTMLElement);
    const grid = document.querySelector('[data-pane-grid]')!;
    expect(grid.contains(side)).toBe(false);
    // Its column and the grid's box are siblings in one row.
    expect(side.parentElement!.parentElement).toBe(grid.parentElement!.parentElement);
  });
});

describe('adding a shell', () => {
  function panes() {
    return [...document.querySelectorAll('[data-pane]')] as HTMLElement[];
  }

  it('splits a new shell beside Claude, in the same tab', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));

    await userEvent.click(screen.getByLabelText('Split'));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Shell to the right/ }));

    // Two panes of one session: its Claude and a new shell, two real ptys,
    // still one tab and one row in the sidebar.
    await waitFor(() => expect(panes()).toHaveLength(2));
    expect(activeTabLabels()).toEqual(['Claude', 'Shell']);
    await waitFor(() => expect(painted().sort()).toEqual(['tab-alpha', 'tab-alpha::shell:1']));
    expect(sessionTabs()).toEqual(['Alpha']);
    expect([...document.querySelectorAll('[data-session-name]')]
      .filter((n) => n.textContent === 'Alpha')).toHaveLength(1);
  });

  it('each split is another shell, and closing one kills only that shell', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));

    // Ctrl+Shift+D off macOS (jsdom isn't a Mac); ⌘D on one.
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true, shiftKey: true, altKey: true });
    await waitFor(() => expect(panes()).toHaveLength(3));
    expect(activeTabLabels().sort()).toEqual(['Claude', 'Shell', 'Shell 2']);

    await userEvent.click(screen.getByLabelText('Close Shell 2'));
    await waitFor(() => expect(panes()).toHaveLength(2));
    expect(ipc.killPty).toHaveBeenCalledWith('tab-alpha::shell:2');
    expect(ipc.killPty).not.toHaveBeenCalledWith('tab-alpha');
  });
});

describe('closing a tab with splits', () => {
  it('kills its split shells, so the next split is a fresh one', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(painted().sort()).toEqual(['tab-alpha', 'tab-alpha::shell:1']));
    await waitFor(() => expect(vi.mocked(ipc.spawnPty).mock.calls.some((c) => c[0].tabId === 'tab-alpha::shell:1')).toBe(true));

    await userEvent.click(screen.getByLabelText('Close tab Alpha'));
    expect(ipc.killPty).toHaveBeenCalledWith('tab-alpha::shell:1');
    expect(ipc.killPty).not.toHaveBeenCalledWith('tab-alpha');

    vi.mocked(ipc.spawnPty).mockClear();
    fireEvent.click(sessionRow('Alpha'));
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(vi.mocked(ipc.spawnPty).mock.calls.some((c) => c[0].tabId === 'tab-alpha::shell:1')).toBe(true));
  });
});

describe('the logbook', () => {
  it('opens from the usage meter as a tab of its own, beside the sessions', async () => {
    const soon = new Date(Date.now() + 3600_000).toISOString();
    vi.mocked(ipc.getSessionUsageStats).mockResolvedValue({
      available: true, session: { percent: 42, resetsAtIso: soon }, week: { percent: 18, resetsAtIso: soon },
      fetchedAtMs: Date.now(), fromCache: false,
    } as never);
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));

    await userEvent.click(await screen.findByTestId('usage-meter'));
    await userEvent.click(screen.getByRole('button', { name: 'Open the logbook' }));
    const logbook = () => document.querySelector('[data-extra-tab]') as HTMLElement | null;
    await waitFor(() => expect(logbook()).toHaveAttribute('aria-selected', 'true'));
    // Nothing of Alpha's is painted while the logbook is up, but its tab stays.
    expect(painted()).toEqual([]);
    expect(sessionTabs()).toEqual(['Alpha']);
    expect(currentSessionTab()).toBeNull();

    // Back to the session; the logbook keeps its tab until closed.
    fireEvent.mouseDown(document.querySelector('[data-session-tab]')!, { button: 0 });
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));
    expect(logbook()).toHaveAttribute('aria-selected', 'false');
    await userEvent.click(screen.getByLabelText('Close tab Logbook'));
    expect(logbook()).toBeNull();
  });
});

describe('starting a session', () => {
  it('⌘N twice still starts Claude with no questions asked', async () => {
    render(<App />);
    await ready();
    fireEvent.keyDown(window, { key: 'n', metaKey: true });
    await screen.findByRole('dialog', { name: 'New session' });
    fireEvent.keyDown(window, { key: 'n', metaKey: true });

    await waitFor(() => expect(ipc.spawnPty).toHaveBeenCalledTimes(1));
    expect(lastCall(vi.mocked(ipc.spawnPty).mock.calls)[0].kind).toBe('claude');
    expect(ipc.pickFolder).not.toHaveBeenCalled();
  });

  it('can start Claude and its shell together, laid out up front', async () => {
    // The layout is chosen at the moment you start something, because that is
    // when you already know which kind of job this is.
    render(<App />);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: /New session/ }));
    await userEvent.click(await screen.findByRole('radio', { name: /Agent \+ Shell/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Start session' }));

    await waitFor(() => expect(document.querySelectorAll('[data-pane-tab]')).toHaveLength(2));
    const spawned = vi.mocked(ipc.spawnPty).mock.calls.map((c) => c[0].kind);
    expect(spawned).toContain('claude');
    expect(spawned).toContain('powershell');
    // Two ptys, one session, one row in the sidebar.
    await waitFor(() => expect(document.querySelectorAll('[data-session-row]')).toHaveLength(4));
  });

  it('can start a plain shell with no Claude at all', async () => {
    render(<App />);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: /New session/ }));
    await userEvent.click(await screen.findByRole('radio', { name: /^Shell/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Start session' }));

    await waitFor(() => expect(ipc.spawnPty).toHaveBeenCalled());
    const spawn = lastCall(vi.mocked(ipc.spawnPty).mock.calls)[0];
    expect(spawn.kind).toBe('powershell');
    expect(spawn.cwd).toMatch(/\.tmt[/\\]scratch[/\\]/);
  });
});

describe('the file explorer', () => {
  // The reported bug: the menu is portaled outside the peeked panel, so the
  // click on its item counted as "outside", closed the panel, and unmounted
  // the menu before the item could fire. Nothing opened.
  it('Show in Finder works from a peeked panel', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await userEvent.click(await screen.findByLabelText('Right side'));
    await userEvent.click(await screen.findByLabelText('Show the right side'));
    const panel = await waitFor(() => {
      const el = document.querySelector('[data-right-side-peek]');
      if (!el) throw new Error('no peek');
      return el as HTMLElement;
    });
    await userEvent.click(within(panel).getByRole('tab', { name: 'Files' }));

    fireEvent.contextMenu(within(within(panel).getByRole('tabpanel', { name: 'Files' })).getByText('proj'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Show in Finder' }));

    expect(ipc.revealInFileManager).toHaveBeenCalledWith('/proj');
  });
});

describe('the New session dialog', () => {
  it('starts in the picked project, under the name you gave it', async () => {
    render(<App />);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: /New session/ }));
    await userEvent.click(await screen.findByRole('radio', { name: /proj/ }));
    await userEvent.type(screen.getByLabelText(/^Name/), 'ABC-1 move repo');
    await userEvent.click(screen.getByRole('button', { name: 'Start session' }));

    await waitFor(() => expect(ipc.spawnPty).toHaveBeenCalled());
    expect(lastCall(vi.mocked(ipc.spawnPty).mock.calls)[0].cwd).toBe('/proj');
    expect(ipc.createScratchDir).not.toHaveBeenCalled();
    await waitFor(() => expect(groupOfRow(sessionRow('ABC-1 move repo'))).toBe('proj'));
  });

  it('Cancel starts nothing', async () => {
    render(<App />);
    await ready();
    await userEvent.click(screen.getByRole('button', { name: /New session/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(ipc.spawnPty).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('dragging tabs around the workspace', () => {
  /** A dataTransfer whose `types` grows as `setData` is called, like the real
   *  one — the drop targets decide from `types` during dragover, where
   *  `getData` is blocked. */
  function fakeDataTransfer() {
    const store = new Map<string, string>();
    return {
      get types() { return [...store.keys()]; },
      setData: (t: string, v: string) => { store.set(t, v); },
      getData: (t: string) => store.get(t) ?? '',
      effectAllowed: '',
      dropEffect: '',
    };
  }

  it('a session dragged from the sidebar onto a pane edge splits it', async () => {
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await waitFor(() => expect(painted()).toEqual(['tab-alpha']));
    expect(document.querySelectorAll('[data-pane]')).toHaveLength(1);

    const tab = sessionRow('Beta');
    const dataTransfer = fakeDataTransfer();
    fireEvent.dragStart(tab, { dataTransfer });

    // Drop zones only exist mid-drag, exactly as a real pointer would meet them.
    const zone = await waitFor(() => {
      const z = document.querySelector('[data-pane] .z-30') as HTMLElement;
      expect(z).not.toBeNull();
      return z;
    });
    Object.defineProperty(zone, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 }),
    });
    for (const type of ['dragOver', 'drop'] as const) {
      const ev = createEvent[type](zone, { dataTransfer });
      Object.defineProperty(ev, 'clientX', { value: 390 });
      Object.defineProperty(ev, 'clientY', { value: 100 });
      fireEvent(zone, ev);
    }

    // Two panes, one tab each, both terminals live.
    await waitFor(() => expect(document.querySelectorAll('[data-pane]')).toHaveLength(2));
    expect(painted().sort()).toEqual(['tab-alpha', 'tab-beta']);
    expect(activeTabLabels().sort()).toEqual(['Beta', 'Claude']);
  });
});

describe('tmt start', () => {
  type CliStart = Parameters<typeof ipc.onCliStart>[0];
  type Status = Parameters<typeof ipc.onTabStatus>[0];

  async function boot() {
    let cli: CliStart | null = null;
    let status: Status | null = null;
    vi.mocked(ipc.onCliStart).mockImplementation(async (cb) => { cli = cb; return () => {}; });
    vi.mocked(ipc.onTabStatus).mockImplementation(async (cb) => { status = cb; return () => {}; });
    render(<App />);
    await ready();
    return { cli: () => cli!, status: () => status! };
  }

  it('opens the session an agent asks for beside its own, in the background, and submits the task', async () => {
    const { cli, status } = await boot();
    await act(async () => {
      cli()({ requestId: 'r1', parentTabId: 'tab-alpha', agent: 'qwen', model: 'basalt', name: null, branch: false, prompt: 'Summarize the logs' });
    });
    await waitFor(() => expect(ipc.cliReply).toHaveBeenCalled());
    const [requestId, reply] = lastCall(vi.mocked(ipc.cliReply).mock.calls) as [string, { session: string; cwd: string }];
    expect(requestId).toBe('r1');
    expect(reply.cwd).toBe('/proj');

    const spawn = lastCall(vi.mocked(ipc.spawnPty).mock.calls)[0];
    expect(spawn).toMatchObject({ tabId: reply.session, agent: 'qwen', model: 'basalt', cwd: '/proj', worker: true });
    // You were somewhere; an agent opening a session doesn't move you.
    expect(currentSessionTab()).toBeNull();

    // Once it's up: the task is pasted, then submitted as its own keystroke.
    // Not at once: Qwen's SessionStart comes before its input is enabled, and
    // it ignores an Enter right after a paste.
    act(() => status()(reply.session, 'idle'));
    expect(ipc.writeToPty).not.toHaveBeenCalled();
    await waitFor(() => expect(ipc.writeToPty).toHaveBeenCalledWith(reply.session, expect.stringMatching(/^\x1b\[200~\[From the agent in session "Alpha"[^\]]*\]\n\nSummarize the logs\x1b\[201~$/)), { timeout: 2000 });
    const pastedAt = Date.now();
    expect(ipc.writeToPty).not.toHaveBeenCalledWith(reply.session, '\r');
    await waitFor(() => expect(ipc.writeToPty).toHaveBeenCalledWith(reply.session, '\r'), { timeout: 1500 });
    expect(Date.now() - pastedAt).toBeGreaterThan(500);
  });

  it('presses Enter once more when the submitted task started nothing', async () => {
    const { cli, status } = await boot();
    const start = async (requestId: string) => {
      await act(async () => {
        cli()({ requestId, parentTabId: 'tab-alpha', agent: 'claude', model: null, name: null, branch: false, prompt: 'Go' });
      });
      await waitFor(() => expect(ipc.cliReply).toHaveBeenCalledWith(requestId, expect.anything()));
      const [, reply] = lastCall(vi.mocked(ipc.cliReply).mock.calls) as [string, { session: string }];
      act(() => status()(reply.session, 'idle'));
      return reply.session;
    };
    const enters = (s: string) => vi.mocked(ipc.writeToPty).mock.calls.filter(([t, d]) => t === s && d === '\r').length;

    // Taken: it started working, so one Enter was enough.
    const taken = await start('r3');
    await waitFor(() => expect(enters(taken)).toBe(1));
    act(() => status()(taken, 'working'));
    // Dropped: still idle a while after Enter, so Enter goes again.
    const dropped = await start('r4');
    await waitFor(() => expect(enters(dropped)).toBe(2), { timeout: 7000 });
    expect(enters(taken)).toBe(1);
  }, 10000);

  it('refuses a branch for a session in the Inbox, which has no repo to branch', async () => {
    const { cli } = await boot();
    await act(async () => {
      cli()({ requestId: 'r2', parentTabId: 'tab-loose', agent: 'qwen', model: null, name: null, branch: true, prompt: 'x' });
    });
    await waitFor(() => expect(ipc.cliReply).toHaveBeenCalledWith('r2', { error: expect.stringContaining('Inbox') }));
    expect(ipc.spawnPty).not.toHaveBeenCalled();
  });
});

describe('the recap panel', () => {
  it('a topic opens the transcript at its turn; Ask brings the terminal back and sends nothing', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({
      turns: 2, away: null,
      recap: {
        now: 'Waits', done: [], how: '', yours: '', idea: '', steps: [], why: 'Same scope.', checked: [], unchecked: [], options: [], explained: true, turns: 2, model: 'Sonnet 5.5', at: '',
        topics: [{ title: 'Only thread', status: 'open', fromTurn: 2, toTurn: 2 }],
      },
    });
    vi.mocked(ipc.readTranscript).mockResolvedValue([
      { role: 'user', timestamp: null, turn: 1, blocks: [{ kind: 'text', text: 'first' }] },
      { role: 'user', timestamp: null, turn: 2, blocks: [{ kind: 'text', text: 'second' }] },
    ]);
    const shown: (string | undefined)[] = [];
    Element.prototype.scrollIntoView = function () { shown.push((this as HTMLElement).dataset.turn); };
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    // The right side opens on Recap by default.
    await userEvent.click(await screen.findByRole('button', { name: 'turn 2' }));
    await waitFor(() => expect(shown.filter(Boolean)).toEqual(['2']));
    const transcript = screen.getByRole('button', { name: 'Transcript' });
    expect(transcript.getAttribute('aria-pressed')).toBe('true');

    // Opened again, it starts at the end, not at that turn.
    await userEvent.click(transcript);
    await userEvent.click(transcript);
    await screen.findByText('second');
    expect(shown.filter(Boolean)).toEqual(['2']);

    vi.mocked(ipc.writeToPty).mockClear();
    await userEvent.click(screen.getByRole('tab', { name: 'Recap' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Ask about Why this way' }));
    // The transcript never stood in the terminal's place: it is still there.
    expect(painted()).toEqual(['tab-alpha']);
    const typed = vi.mocked(ipc.writeToPty).mock.calls.map((c) => c[1]).join('');
    expect(typed).toContain('/btw Why this way');
    expect(typed).not.toMatch(/\r|\n/);
  });
});

describe('fork a recap topic', () => {
  it('a copy of the whole session forks the parent, sits under it, and is no worker', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({
      turns: 4, away: null,
      recap: {
        now: 'On the new thread', done: [], how: '', yours: '', idea: '', steps: [], why: '', checked: [], unchecked: [], options: [], explained: true, turns: 4, model: 'Haiku', at: '',
        topics: [
          { title: 'Old thread', status: 'open', fromTurn: 1, toTurn: 2 },
          { title: 'New thread', status: 'open', fromTurn: 3, toTurn: 4 },
        ],
      },
    });
    render(<App />);
    await ready();
    fireEvent.click(sessionRow('Alpha'));
    await openMenu(await screen.findByRole('button', { name: 'Fork Old thread' }));
    await userEvent.click(await screen.findByText('With the whole session'));

    await waitFor(() => expect(lastCall(vi.mocked(ipc.spawnPty).mock.calls)[0].forkSession).toBe(true));
    const spawn = lastCall(vi.mocked(ipc.spawnPty).mock.calls)[0];
    expect(spawn.resumeSessionId).toBe('sess-a');
    expect(spawn.worker).toBe(false);
    expect(spawn.tabId).not.toBe('tab-alpha');
    await waitFor(() => expect(currentSessionTab()).toBe('Old thread'));
    // Saved as a fork of sess-a naming its topic, so a restart before its own
    // id arrives forks again instead of resuming the parent, and the recap can
    // link the topic to this session instead of offering Fork again.
    await waitFor(() => {
      const saved = lastCall(vi.mocked(ipc.saveWorkspace).mock.calls)[0] as { tabs: { name: string; fork?: unknown; parentId?: string }[] };
      expect(saved.tabs.find((t) => t.name === 'Old thread')).toMatchObject({
        fork: { from: 'sess-a', copy: true, topic: { title: 'Old thread', fromTurn: 1 } },
        parentId: 'tab-alpha',
      });
    });
  });
});

describe('an agent using the app (tmt)', () => {
  /** The callback App handed to a mocked ipc listener. */
  const listener = <T,>(mock: unknown) => lastCall((mock as ReturnType<typeof vi.fn>).mock.calls)[0] as (req: T) => Promise<void>;

  it('opens five sessions of a burst and refuses the sixth', async () => {
    render(<App />);
    await screen.findAllByText('Alpha');
    const start = listener<ipc.CliStartRequest>(ipc.onCliStart);
    await act(async () => {
      await Promise.all([1, 2, 3, 4, 5, 6].map((n) => start({
        requestId: `r${n}`, parentTabId: 'tab-alpha', agent: 'claude', model: null, name: `job ${n}`, branch: false, prompt: 'go',
      })));
    });
    const replies = vi.mocked(ipc.cliReply).mock.calls.map(([, reply]) => reply);
    expect(replies.filter((r) => r.session)).toHaveLength(5);
    expect(replies.filter((r) => r.error)).toEqual([{ error: expect.stringContaining('still working') }]);
  });

  it('keeps the prompt back while the folder waits to be trusted', async () => {
    render(<App />);
    await screen.findAllByText('Alpha');
    await act(() => listener<ipc.CliStartRequest>(ipc.onCliStart)({
      requestId: 'r', parentTabId: 'tab-alpha', agent: 'claude', model: null, name: 'job', branch: false, prompt: 'go',
    }));
    const id = lastCall(vi.mocked(ipc.cliReply).mock.calls)[1].session as string;
    const status = lastCall(vi.mocked(ipc.onTabStatus).mock.calls)[0];
    act(() => status(id, 'requires_response', 'Trust this folder?'));
    expect(ipc.writeToPty).not.toHaveBeenCalled();
    expect(sessionRow('job').textContent).toContain('Trust this folder?');
    act(() => status(id, 'idle', undefined));
    // And then says whose it is.
    expect(ipc.writeToPty).toHaveBeenCalledWith(id, expect.stringMatching(/\[From the agent in session "Alpha".*never their approval.*\]\n\ngo/s));
  });

  it('answers a list request with the open sessions', async () => {
    render(<App />);
    await screen.findAllByText('Alpha');
    await act(() => listener<ipc.CliRequest>(ipc.onCliRequest)({ requestId: 'q1', tabId: 'tab-alpha', op: 'list', data: {} }));
    const [id, reply] = lastCall(vi.mocked(ipc.cliReply).mock.calls);
    expect(id).toBe('q1');
    expect((reply.sessions as unknown[]).length).toBe(3);
  });

  it('shows today’s calls from the log after a restart', async () => {
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    const call = { at, session: 'tab-alpha', model: 'd', name: 'DeepSeek: V4', provider: null, cost: 0.002, seconds: 3, prompt: '', files: [], error: null };
    vi.mocked(ipc.providerCalls).mockResolvedValue({ calls: [{ ...call, id: 'a' }, { ...call, id: 'b', error: '429' }], spentToday: 0.004 });
    render(<App />);
    await screen.findAllByText('Alpha');
    const total = await waitFor(() => document.querySelector('[data-model-call="total"]') as HTMLElement);
    expect(total.textContent).toContain('2 model calls');
    expect(total.textContent).toContain('1 failed');
    vi.mocked(ipc.providerCalls).mockResolvedValue({ calls: [], spentToday: 0 });
  });

  it('shows a model call under the session that made it, running and then done', async () => {
    render(<App />);
    await screen.findAllByText('Alpha');
    await act(() => listener<ipc.ProviderCallStart>(ipc.onProviderCallStart)({
      id: 'c1', session: 'tab-alpha', model: 'google/nb', name: 'Nano Banana', makesImages: true, estimate: 0.04,
    }));
    const row = () => document.querySelector('[data-model-call]') as HTMLElement;
    expect(row().dataset.modelCall).toBe('running');
    expect(row().textContent).toContain('Nano Banana · drawing');
    expect(document.querySelectorAll('[data-model-call]')).toHaveLength(1);
    await act(() => listener<ipc.ProviderCall>(ipc.onProviderCall)({
      id: 'c1', at: '', session: 'tab-alpha', model: 'google/nb', name: 'Nano Banana', provider: 'Google', cost: 0.0387,
      seconds: 6, prompt: 'hero', files: ['assets/hero.png'], error: null,
    }));
    expect(row().dataset.modelCall).toBe('done');
    expect(row().textContent).toContain('hero.png');
    expect(row().textContent).toContain('$0.039');
  });

  it('holds a model call for the person, and lets the rest of the session through once allowed', async () => {
    render(<App />);
    await screen.findAllByText('Alpha');
    const approve = (requestId: string) => listener<ipc.CliRequest>(ipc.onCliRequest)({
      requestId, tabId: 'tab-alpha', op: 'approve',
      data: { model: 'google/nb', name: 'Nano Banana', provider: null, prompt: 'a hero image', images: [], imageBytes: [], out: null, estimate: 0.0387, maxUsd: null, spentToday: 0, dailyLimitUsd: 2 },
    });
    await act(() => approve('a1'));
    expect(ipc.cliReply).not.toHaveBeenCalled();
    // A second call while the first waits is turned away, not stacked over it.
    await act(() => approve('a0'));
    expect(lastCall(vi.mocked(ipc.cliReply).mock.calls)).toEqual(['a0', expect.objectContaining({ allowed: false })]);
    expect(sessionRow('Alpha').textContent).toContain('Wants Nano Banana · ≈$0.039');
    // The card is in the session's pane: opening the session shows it.
    await userEvent.click(sessionRow('Alpha'));
    await userEvent.click(await screen.findByText('Allow Nano Banana for this session'));
    expect(lastCall(vi.mocked(ipc.cliReply).mock.calls)).toEqual(['a1', { allowed: true }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // Allowed for the session: the next call to it doesn't wait.
    await act(() => approve('a2'));
    expect(lastCall(vi.mocked(ipc.cliReply).mock.calls)).toEqual(['a2', { allowed: true }]);
  });
});
