import { describe, expect, it } from 'vitest';
import type { Tab } from '@/types';
import { agentCounts, agentLabel, modelShortName, pickModel, rememberModels } from './agents';
import { familyGroups, isUnnamed, nestChildren, restoreTab, rowDetail, toSavedTab, type SessionGroup } from './sessions';

const basalt = { id: 'Qwen4-35B-A3B', name: 'Qwen4 35B-A3B NVFP4 (Basalt)', baseUrl: 'http://127.0.0.1:8081/v1', up: true };
const strata = { id: 'qwen4-udq4', name: 'Qwen4 (Strata)', baseUrl: 'http://127.0.0.1:8080/v1', up: false };
const ollama = { id: 'qwen4:35b', name: 'qwen4:35b', baseUrl: 'http://127.0.0.1:11434/v1', up: true };

describe('pickModel', () => {
  const list = { models: [strata, basalt, ollama], defaultId: 'Qwen4-35B-A3B' };

  it('prefers the last pick, then Qwen’s default, then the first that answers', () => {
    expect(pickModel(list, 'qwen4:35b')?.id).toBe('qwen4:35b');
    expect(pickModel(list, null)?.id).toBe('Qwen4-35B-A3B');
    expect(pickModel({ ...list, defaultId: null }, null)?.id).toBe('Qwen4-35B-A3B');
  });

  it('never preselects a server that is down', () => {
    expect(pickModel(list, 'qwen4-udq4')?.id).toBe('Qwen4-35B-A3B');
    expect(pickModel({ models: [strata], defaultId: 'qwen4-udq4' }, 'qwen4-udq4')).toBeNull();
  });
});

it('modelShortName takes the label in parentheses', () => {
  expect(modelShortName('Qwen4-35B-A3B', [basalt])).toBe('Basalt');
  expect(modelShortName('qwen4:35b', [ollama])).toBe('qwen4:35b');
  expect(modelShortName('unknown')).toBe('unknown');
});

const tab = (over: Partial<Tab>): Tab => ({
  id: 'x', kind: 'claude', name: 'n', shellId: null, cwd: '/p', projectDir: '/p', resumeSessionId: null,
  exited: false, status: 'idle', ...over,
});

it('agentCounts counts live agent sessions, an absent agent being Claude', () => {
  const counts = agentCounts([
    tab({}), tab({ agent: 'qwen' }), tab({ agent: 'qwen', archived: true }), tab({ kind: 'shell', shellId: 'pwsh' }),
  ]);
  expect(counts).toEqual({ claude: 1, qwen: 1 });
});

it('a Qwen session in a worktree survives a restart', () => {
  const saved = toSavedTab(tab({ agent: 'qwen', model: 'Qwen4-35B-A3B', worktree: { path: '/w/x', branch: 'tmt/x' } }));
  const back = restoreTab(saved);
  expect(back.agent).toBe('qwen');
  expect(back.model).toBe('Qwen4-35B-A3B');
  expect(back.worktree).toEqual({ path: '/w/x', branch: 'tmt/x' });
  // A Claude tab saves no agent field at all — files stay as they were.
  expect('agent' in toSavedTab(tab({}))).toBe(false);
});

describe('rowDetail', () => {
  it('keeps who opened a session in view while it works', () => {
    expect(rowDetail('reading a.ts', 'Main', 'repo')).toBe('from Main · reading a.ts');
    expect(rowDetail(undefined, 'Main', 'repo')).toBe('from Main');
    expect(rowDetail('reading a.ts', undefined, 'repo')).toBe('reading a.ts');
    expect(rowDetail(undefined, undefined, 'repo')).toBe('repo');
  });
});

describe('nestChildren', () => {
  const t = (id: string, parentId?: string) => ({ id, ...(parentId ? { parentId } : {}) });
  const shape = (list: { id: string; parentId?: string }[]) =>
    nestChildren(list).map(({ tab, child }) => (child ? `  ${tab.id}` : tab.id));

  it('moves a session an agent opened to just under its opener', () => {
    // The child is newer, so it sorts first — it still lands under its parent.
    expect(shape([t('q', 'c'), t('x'), t('c'), t('q2', 'c')])).toEqual(['x', 'c', '  q', '  q2']);
  });

  it('leaves a session whose opener is elsewhere where it was, and drops nothing', () => {
    expect(shape([t('q', 'gone'), t('a')])).toEqual(['q', 'a']);
    expect(shape([t('a', 'b'), t('b', 'a')])).toEqual(['a', '  b']);
  });
});

it('a Qwen session is unnamed as "Qwen" until auto-named', () => {
  expect(isUnnamed('Qwen')).toBe(true);
  expect(isUnnamed('Claude')).toBe(true);
  expect(isUnnamed('Fix the build')).toBe(false);
});

it('names a session by the model it runs on, not the CLI underneath', () => {
  expect(agentLabel({})).toBe('Claude');
  expect(agentLabel({ agent: 'qwen' })).toBe('Qwen');
  rememberModels([{ id: 'basalt', name: 'Qwen4 (Basalt)', baseUrl: 'http://x/v1', up: true }]);
  expect(agentLabel({ agent: 'qwen', model: 'basalt' })).toBe('Basalt');
  expect(agentLabel({ agent: 'qwen', model: 'openai/gpt-5' })).toBe('openai/gpt-5');
});

describe('familyGroups', () => {
  const g = (groups: Record<string, SessionGroup>) => (t: { id: string }) => groups[t.id];
  const tabs = [{ id: 'p' }, { id: 'a', parentId: 'p' }, { id: 'b', parentId: 'a' }, { id: 'x' }];

  it('keeps finished children with a parent that is working', () => {
    const out = familyGroups(tabs, g({ p: 'now', a: 'today', b: 'today', x: 'today' }));
    expect([out.get('p'), out.get('a'), out.get('b'), out.get('x')]).toEqual(['now', 'now', 'now', 'today']);
  });

  it('brings a quiet parent up with a child that is working', () => {
    const out = familyGroups(tabs, g({ p: 'yesterday', a: 'now', b: 'today', x: 'week' }));
    expect([out.get('p'), out.get('a'), out.get('b'), out.get('x')]).toEqual(['now', 'now', 'now', 'week']);
  });

  it('survives a parent loop and a parent that is gone', () => {
    const loop = [{ id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }, { id: 'c', parentId: 'gone' }];
    const out = familyGroups(loop, g({ a: 'now', b: 'earlier', c: 'week' }));
    expect(out.get('a')).toBe(out.get('b'));
    expect(out.get('c')).toBe('week');
  });
});
