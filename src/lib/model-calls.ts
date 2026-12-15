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

/** How long a finished call keeps a row of its own: long enough to see its
 *  file, then it joins the session's total. */
export const RECENT_MS = 60_000;

/** "DeepSeek: DeepSeek V4.1" → "DeepSeek V4.1": OpenRouter prefixes the maker,
 *  which the sidebar has no room for. */
export const shortName = (name: string) => name.replace(/^[^:]{1,30}:\s+/, '');

export function started(rows: CallRow[], s: ProviderCallStart, at = Date.now()): CallRow[] {
  return [...rows, { id: s.id, tabId: s.session, name: shortName(s.name), state: 'running', makesImages: s.makesImages, startedAt: at, cost: s.estimate }];
}

/** The end of a call: the row it started, or a new one if the start was
 *  missed (the app opened mid-call). */
export function ended(rows: CallRow[], c: ProviderCall, at = Date.now()): CallRow[] {
  const done: Partial<CallRow> = {
    state: c.error ? 'failed' : 'done', endedAt: at, cost: c.cost,
    file: c.files[0]?.split('/').pop(), error: c.error ?? undefined,
  };
  if (c.id && rows.some((r) => r.id === c.id)) return rows.map((r) => (r.id === c.id ? { ...r, ...done } : r));
  return [...rows, { id: c.id || `${c.session}-${at}`, tabId: c.session, name: shortName(c.name), makesImages: false, startedAt: at - c.seconds * 1000, ...done } as CallRow];
}

/** A line under a session. */
export type CallLine =
  /** The one call waiting for the person (one per session at most), and how
   *  many others are under way meanwhile. */
  | { kind: 'waiting'; call: CallRow; running: number }
  /** Calls under way: one, or several shown as one line. */
  | { kind: 'running'; calls: CallRow[] }
  /** The only call finished in the last minute. */
  | { kind: 'result'; call: CallRow }
  | { kind: 'total'; count: number; cost: number; failed: number };

/** At most two lines under a session, however many calls it made: what's
 *  happening now (waiting for you first), then what came of it. Everything
 *  else is in the session's inspector. */
export function forSession(rows: CallRow[], tabId: string, now: number): CallLine[] {
  const mine = rows.filter((r) => r.tabId === tabId);
  const running = mine.filter((r) => r.state === 'running');
  const waiting = mine.find((r) => r.state === 'waiting');
  const finished = mine.filter((r) => r.endedAt !== undefined);
  const recent = finished.filter((r) => now - r.endedAt! <= RECENT_MS);
  const lines: CallLine[] = [];
  if (waiting) lines.push({ kind: 'waiting', call: waiting, running: running.length });
  else if (running.length) lines.push({ kind: 'running', calls: running });
  if (recent.length === 1) lines.push({ kind: 'result', call: recent[0] });
  else if (finished.length) {
    lines.push({
      kind: 'total', count: finished.length,
      cost: finished.reduce((s, r) => s + r.cost, 0), failed: finished.filter((r) => r.state === 'failed').length,
    });
  }
  return lines;
}
