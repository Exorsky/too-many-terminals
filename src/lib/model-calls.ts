import type { ProviderCall, ProviderCallStart } from '@/lib/ipc';

/** A `tmt ask` call as the sidebar shows it, under the session that made it:
 *  waiting for the person, running, done or failed. Kept in memory for the
 *  app's life; the log (`~/.tmt/asks.jsonl`) and the inspector have the rest. */
export interface CallRow {
  id: string;
  tabId: string;
  name: string;
  state: 'waiting' | 'running' | 'done' | 'failed';
  makesImages: boolean;
  startedAt: number;
  endedAt?: number;
  /** Before it ends, the estimate. */
  cost: number;
  file?: string;
  error?: string;
}

/** How long a finished call keeps a row of its own before it folds. */
export const FOLD_AFTER_MS = 10 * 60_000;

export function started(rows: CallRow[], s: ProviderCallStart, at = Date.now()): CallRow[] {
  return [...rows, { id: s.id, tabId: s.session, name: s.name, state: 'running', makesImages: s.makesImages, startedAt: at, cost: s.estimate }];
}

/** The end of a call: the row it started, or a new one if the start was
 *  missed (the app opened mid-call). */
export function ended(rows: CallRow[], c: ProviderCall, at = Date.now()): CallRow[] {
  const done: Partial<CallRow> = {
    state: c.error ? 'failed' : 'done', endedAt: at, cost: c.cost,
    file: c.files[0]?.split('/').pop(), error: c.error ?? undefined,
  };
  if (c.id && rows.some((r) => r.id === c.id)) return rows.map((r) => (r.id === c.id ? { ...r, ...done } : r));
  return [...rows, { id: c.id || `${c.session}-${at}`, tabId: c.session, name: c.name, makesImages: false, startedAt: at - c.seconds * 1000, cost: 0, ...done } as CallRow];
}

/** One session's rows: what's under way or recent, one by one; the older
 *  ones folded into a count and a total. */
export function forSession(rows: CallRow[], tabId: string, now: number): { shown: CallRow[]; folded: { count: number; cost: number } } {
  const mine = rows.filter((r) => r.tabId === tabId);
  const old = (r: CallRow) => r.endedAt !== undefined && now - r.endedAt > FOLD_AFTER_MS;
  const folded = mine.filter(old);
  return { shown: mine.filter((r) => !old(r)), folded: { count: folded.length, cost: folded.reduce((s, r) => s + r.cost, 0) } };
}
