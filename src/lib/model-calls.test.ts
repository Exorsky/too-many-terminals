import { describe, expect, it } from 'vitest';
import { ended, forSession, started, shortName, RECENT_MS } from './model-calls';
import type { ProviderCall } from '@/lib/ipc';

const start = { id: 'c1', session: 't1', model: 'google/nb', name: 'Google: Nano Banana 3', makesImages: true, estimate: 0.04 };
const end = (over: Partial<ProviderCall> = {}): ProviderCall => ({
  id: 'c1', at: '', session: 't1', model: 'google/nb', name: 'Google: Nano Banana 3', provider: null, cost: 0.039, seconds: 6,
  prompt: '', files: ['assets/hero.png'], error: null, ...over,
});
const many = (n: number, at: number) => Array.from({ length: n }, (_, i) => ({ ...start, id: `p${i}` }))
  .reduce((rows, s) => started(rows, s, at), [] as ReturnType<typeof started>);

describe('model call rows', () => {
  it('drops the maker from the name', () => {
    expect(shortName('DeepSeek: DeepSeek V4.1 Flash')).toBe('DeepSeek V4.1 Flash');
    expect(shortName('Qwen4 35B')).toBe('Qwen4 35B');
  });

  it('runs, then ends with its cost and file', () => {
    let rows = started([], start, 1000);
    expect(rows[0]).toMatchObject({ state: 'running', cost: 0.04, name: 'Nano Banana 3' });
    rows = ended(rows, end(), 7000);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'done', cost: 0.039, file: 'hero.png', endedAt: 7000 });
  });

  it('keeps the cost of an end whose start it missed', () => {
    const rows = ended([], end({ id: 'x', error: 'the provider answered 429', cost: 0.01 }), 5000);
    expect(rows[0]).toMatchObject({ state: 'failed', cost: 0.01, startedAt: -1000 });
  });

  it('shows twelve pictures as one running line', () => {
    const lines = forSession(many(12, 0), 't1', 1000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: 'running' });
    expect(lines[0].kind === 'running' && lines[0].calls).toHaveLength(12);
  });

  it('puts the call waiting for you first, with what runs meanwhile', () => {
    const rows = [...many(2, 0), { id: 'w', tabId: 't1', name: 'GPT', state: 'waiting' as const, makesImages: false, startedAt: 0, cost: 0.2 }];
    expect(forSession(rows, 't1', 1000)).toEqual([expect.objectContaining({ kind: 'waiting', running: 2 })]);
  });

  it('shows the only fresh result on its own, then folds it into the total', () => {
    let rows = ended(started([], start, 0), end(), 1000);
    expect(forSession(rows, 't1', 2000)).toEqual([expect.objectContaining({ kind: 'result' })]);
    rows = ended(rows, end({ id: 'f', error: '429', cost: 0 }), 1000 + RECENT_MS + 5);
    expect(forSession(rows, 't1', 1000 + RECENT_MS + 10).map((l) => l.kind)).toEqual(['result']);
    expect(forSession(rows, 't1', 1000 + 3 * RECENT_MS)).toEqual([{ kind: 'total', count: 2, cost: 0.039, failed: 1 }]);
  });

  it('never shows more than two lines, and nothing for another session', () => {
    let rows = many(5, 0);
    for (let i = 0; i < 5; i++) rows = ended(rows, end({ id: `p${i}` }), 500);
    rows = [...rows, ...many(3, 600).map((r, i) => ({ ...r, id: `q${i}` }))];
    const lines = forSession(rows, 't1', 1000);
    expect(lines.map((l) => l.kind)).toEqual(['running', 'total']);
    expect(forSession(rows, 'other', 1000)).toEqual([]);
  });
});
