import { describe, expect, it } from 'vitest';
import { ended, forSession, started, FOLD_AFTER_MS } from './model-calls';
import type { ProviderCall } from '@/lib/ipc';

const start = { id: 'c1', session: 't1', model: 'google/nb', name: 'Nano Banana', makesImages: true, estimate: 0.04 };
const end = (over: Partial<ProviderCall> = {}): ProviderCall => ({
  id: 'c1', at: '', session: 't1', model: 'google/nb', name: 'Nano Banana', provider: null, cost: 0.039, seconds: 6,
  prompt: '', files: ['assets/hero.png'], error: null, ...over,
});

describe('model call rows', () => {
  it('runs, then ends with its cost and file', () => {
    let rows = started([], start, 1000);
    expect(rows[0]).toMatchObject({ state: 'running', cost: 0.04 });
    rows = ended(rows, end(), 7000);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'done', cost: 0.039, file: 'hero.png', endedAt: 7000 });
  });

  it('shows a failure in the provider’s words, and an end whose start it missed', () => {
    const rows = ended([], end({ id: 'x', error: 'the provider answered 429' }), 5000);
    expect(rows[0]).toMatchObject({ state: 'failed', error: 'the provider answered 429', startedAt: -1000 });
  });

  it('folds calls finished over ten minutes ago into a count and a total', () => {
    let rows = ended(started([], start, 0), end(), 1000);
    rows = started(rows, { ...start, id: 'c2' }, 2000);
    rows = started(rows, { ...start, id: 'c3', session: 'other' }, 2000);
    const { shown, folded } = forSession(rows, 't1', 1000 + FOLD_AFTER_MS + 1);
    expect(shown.map((r) => r.id)).toEqual(['c2']);
    expect(folded).toEqual({ count: 1, cost: 0.039 });
  });
});
