import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentNote, answerCli, LIST_LIMIT, MAX_WORKING_CHILDREN, startRefusal, staysAwake } from './agent-cli';
import { getTasks, newTask, resetTasksForTest } from './tasks';
import type { Tab } from '@/types';

vi.mock('@/lib/ipc', () => ({ saveTasks: vi.fn().mockResolvedValue(undefined), loadTasks: vi.fn().mockResolvedValue([]) }));

function tab(id: string, patch: Partial<Tab> = {}): Tab {
  return {
    id, kind: 'claude', name: id, shellId: null, cwd: '/proj', projectDir: '/proj',
    resumeSessionId: `sess-${id}`, exited: false, status: 'idle', ...patch,
  };
}

const me = tab('me');
const mine = tab('mine', { parentId: 'me', status: 'working', statusDetail: 'running pnpm test' });
const other = tab('other', { status: 'requires_response', statusDetail: 'Permission · git push' });
const qwen = tab('qwen', { agent: 'qwen' });
const tabs = [me, mine, other, qwen, tab('old', { archived: true }), tab('shell', { kind: 'zsh' as Tab['kind'] })];

const ask = (tabId: string, op: 'list' | 'todo' | 'recap' | 'search' | 'access', data: Record<string, unknown> = {}, all = tabs) =>
  answerCli({ tabId, op, data }, all) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => resetTasksForTest());

describe('tmt list', () => {
  it('says what each session is doing or asking, without shells or archived ones', () => {
    const { sessions } = ask('me', 'list');
    expect(sessions.map((s: { session: string }) => s.session)).toEqual(['me', 'mine', 'other', 'qwen']);
    expect(sessions[0]).toMatchObject({ you: true, state: 'idle' });
    expect(sessions[1]).toMatchObject({ openedByYou: true, state: 'working', doing: 'running pnpm test' });
    expect(sessions[2]).toMatchObject({ state: 'needs the person', asking: 'Permission · git push' });
    expect(ask('me', 'list', { all: true }).sessions).toHaveLength(5);
  });
});

describe('tmt search', () => {
  it('names the hits for a Claude session, and is closed to a Qwen one', () => {
    const { sessions } = ask('me', 'search');
    expect(sessions).toContainEqual({ session: 'me', name: 'me', sessionId: 'sess-me', you: true });
    expect(sessions).toContainEqual({ session: 'old', name: 'old', sessionId: 'sess-old', you: false });
    expect(ask('qwen', 'search').error).toMatch(/Qwen/);
    const child = tab('child', { parentId: 'qwen' });
    expect(ask('child', 'search', {}, [...tabs, child]).error).toMatch(/Qwen/);
  });
});

describe('a long list', () => {
  const old = Array.from({ length: 50 }, (_, i) => tab(`old${i}`, { dormant: true, name: i === 49 ? 'VPN outage' : `n${i}`, archived: i === 49 }));
  const lastUsed = new Map(old.map((t, i) => [t.resumeSessionId!, new Date(2026, 10, 1).getTime() - i * 86_400_000]));
  const list = (op: 'list' | 'recap', data: Record<string, unknown>) =>
    answerCli({ tabId: 'me', op, data }, [...old, me, mine], lastUsed) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

  it('gives the running ones and the latest others, with dates, and says what it left out', () => {
    const { sessions, more } = list('list', {});
    expect(sessions).toHaveLength(LIST_LIMIT);
    const ids = sessions.map((s: { session: string }) => s.session);
    expect(ids).toEqual(expect.arrayContaining(['me', 'mine', 'old0']));
    expect(sessions.find((s: { session: string }) => s.session === 'old0').lastActive).toBe('2026-11-01T00:00');
    expect(more).toMatch(/^31 older/);
    expect(list('recap', {}).sessions).toHaveLength(LIST_LIMIT);
    expect(list('list', { all: true }).sessions).toHaveLength(52);
  });

  it('finds an old, archived one by name', () => {
    const { sessions, more } = list('list', { grep: 'vpn' });
    expect(sessions.map((s: { name: string }) => s.name)).toEqual(['VPN outage']);
    expect(more).toBeUndefined();
  });
});

describe('agentNote', () => {
  it('says who wrote the text, and can be taken off again whatever the name', () => {
    const note = agentNote(tab('x', { name: 'A "b" [c]\nd' }));
    expect(note).toMatch(/^\[From the agent in session "A b c d"/);
    expect(note.indexOf(']')).toBe(note.trimEnd().length - 1);
  });

  it('goes with leave to write, and only then', () => {
    expect(ask('me', 'access', { session: 'mine', write: true }).note).toBe(agentNote(me));
    expect(ask('me', 'access', { session: 'mine', write: false }).note).toBeUndefined();
  });
});

describe('staysAwake', () => {
  it('holds an opener while what it opened is at work', () => {
    expect(staysAwake(me, [me, mine])).toBe(true);
    expect(staysAwake(me, [me, tab('mine', { parentId: 'me' })])).toBe(false);
  });

  it('holds a finished child while its opener is awake, but not a fork', () => {
    const child = tab('child', { parentId: 'me' });
    expect(staysAwake(child, [me, child])).toBe(true);
    expect(staysAwake(child, [tab('me', { dormant: true }), child])).toBe(false);
    expect(staysAwake(child, [child])).toBe(false);
    expect(staysAwake(tab('f', { parentId: 'me', fork: {} as Tab['fork'] }), [me])).toBe(false);
  });
});

describe('access', () => {
  it('lets an agent read any session but write only to one it opened', () => {
    expect(ask('me', 'access', { session: 'other', write: false })).toMatchObject({ session: 'other', sessionId: 'sess-other' });
    expect(ask('me', 'access', { session: 'other', write: true }).error).toMatch(/only to sessions you opened/);
    expect(ask('me', 'access', { session: 'mine', write: true }).error).toBeUndefined();
    // A fork is the person's, though it sits under the session too.
    const fork = tab('fork', { parentId: 'me', fork: {} as Tab['fork'] });
    expect(ask('me', 'access', { session: 'fork', write: true }, [...tabs, fork]).error).toBeDefined();
    expect(ask('me', 'access', { session: 'nope' }).error).toMatch(/unknown session/);
    expect(ask('gone', 'list').error).toBeDefined();
  });

  it('keeps a Qwen session, and what it opened, to their own sessions', () => {
    const child = tab('child', { parentId: 'qwen' });
    const all = [...tabs, child];
    expect(ask('qwen', 'list', {}, all).sessions.map((s: { session: string }) => s.session)).toEqual(['qwen', 'child']);
    expect(ask('qwen', 'recap', {}, all).sessions).toHaveLength(2);
    expect(ask('qwen', 'access', { session: 'other' }, all).error).toBeDefined();
    expect(ask('qwen', 'recap', { session: 'other' }, all).error).toBeDefined();
    expect(ask('child', 'list', {}, all).sessions).toHaveLength(1);
  });
});

describe('tmt todo', () => {
  it('adds a To-Do to the caller’s project, linked to its session', () => {
    const { todo } = ask('me', 'todo', { action: 'add', title: 'Rotate the cert', due: '2026-12-20', priority: 'high', tags: ['infra'] });
    expect(todo).toMatchObject({ title: 'Rotate the cert', due: '2026-12-20', priority: 'high', project: '/proj', sessions: ['me'] });
    expect(new Date(getTasks()[0].dueAt!).getDate()).toBe(20);
    expect(getTasks()[0].done).toBe(false);
  });

  it('edits only what was asked, and never completes one', () => {
    resetTasksForTest([newTask({ id: 't1', title: 'Old', description: 'keep', dueAt: 1 })]);
    expect(ask('me', 'todo', { action: 'edit', id: 't1', title: 'New', due: 'none', done: true }).todo).toMatchObject({ title: 'New', due: null });
    expect(getTasks()[0]).toMatchObject({ title: 'New', description: 'keep', dueAt: null, done: false });
  });

  it('refuses what it can’t read instead of guessing', () => {
    resetTasksForTest([newTask({ id: 't1', title: 'A' })]);
    for (const bad of [{ due: 'tomorrow' }, { due: '2026-02-30' }, { priority: 'urgent' }, { title: ' ' }, {}]) {
      expect(ask('me', 'todo', { action: 'edit', id: 't1', ...bad }).error, JSON.stringify(bad)).toBeDefined();
    }
    expect(ask('me', 'todo', { action: 'edit', id: 'nope', title: 'x' }).error).toMatch(/no To-Do/);
    expect(getTasks()[0].title).toBe('A');
  });

  it('lists open ones, and all on request', () => {
    resetTasksForTest([newTask({ id: 'a', title: 'A' }), newTask({ id: 'b', title: 'B', done: true })]);
    expect(ask('me', 'todo', { action: 'list' }).todos).toHaveLength(1);
    expect(ask('me', 'todo', { action: 'list', all: true }).todos).toHaveLength(2);
  });

  it('shows a Qwen session only its own, even when it is the only session open', () => {
    resetTasksForTest([newTask({ id: 'a', title: 'Private' }), newTask({ id: 'b', title: 'Mine', sessionIds: ['qwen'] })]);
    const { todos } = ask('qwen', 'todo', { action: 'list' }, [qwen]);
    expect(todos.map((t: { id: string }) => t.id)).toEqual(['b']);
    expect(ask('qwen', 'todo', { action: 'edit', id: 'a', title: 'x' }, [qwen]).error).toBeDefined();
  });
});

describe('startRefusal', () => {
  it('stops an opened session from opening more, but not a fork', () => {
    expect(startRefusal(mine, tabs, 0)).toMatch(/opened by another agent/);
    expect(startRefusal(tab('f', { parentId: 'me', fork: {} as Tab['fork'] }), tabs, 0)).toBeNull();
  });

  it('counts the ones at work and on their way, not the finished', () => {
    const working = (n: number) => Array.from({ length: n }, (_, i) => tab(`w${i}`, { parentId: 'me', status: 'working' }));
    const finished = Array.from({ length: 9 }, (_, i) => tab(`d${i}`, { parentId: 'me' }));
    expect(startRefusal(me, [me, ...finished, ...working(MAX_WORKING_CHILDREN - 1)], 0)).toBeNull();
    expect(startRefusal(me, [me, ...working(MAX_WORKING_CHILDREN - 1)], 1)).toMatch(/still working/);
    expect(startRefusal(me, [me, ...working(MAX_WORKING_CHILDREN)], 0)).toMatch(/still working/);
  });
});

describe('caller', () => {
  it('gives `tmt ask` the folder its files must stay in and which agent asks', () => {
    expect(answerCli({ tabId: 'me', op: 'caller', data: {} }, tabs)).toEqual({ cwd: '/proj', agent: 'claude' });
    expect(answerCli({ tabId: 'qwen', op: 'caller', data: {} }, tabs)).toMatchObject({ agent: 'qwen' });
    expect(answerCli({ tabId: 'gone', op: 'caller', data: {} }, tabs)).toHaveProperty('error');
  });
});
