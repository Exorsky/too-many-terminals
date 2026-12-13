import { recencyOf, sessionState } from '@/lib/sessions';
import type { SessionStat, Tab } from '@/types';

/** How far back "recent" reaches: a project touched within it earns a square. */
export const RECENT_MS = 3 * 24 * 60 * 60 * 1000;
/** Most squares the auto section may take, so the rail never scrolls. */
export const RECENT_CAP = 6;

/** Two letters for a project's square: the first letters of its first two
 *  words (`flight-tracker` → FT, `3d-slasher-test` → 3S), or its first two
 *  characters when it is one word (`vps` → VP). */
export function monogram(name: string): string {
  const words = name.split(/[-_.\s]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2);
  return letters.toUpperCase();
}

/** Which projects get a square on the rail.
 *
 *  `pinned`: the ones you pinned, in your order, still open as projects.
 *  `recent`: the rest that have a session running or waiting on you, or one
 *  touched within `RECENT_MS` — newest first, at most `RECENT_CAP` — plus the
 *  project you are in, so where you are always has a square. "Has sessions"
 *  is no test: sessions pile up in nearly every project, while only a handful
 *  are worked on in any given week. */
export function railProjects({ projects, pinned, tabs, lastUsed, now, current }: {
  projects: string[];
  pinned: string[];
  tabs: Tab[];
  lastUsed: Map<string, number>;
  now: number;
  /** The scope on screen: a project's directory, or anything else for none. */
  current: string | null;
}): { pinned: string[]; recent: string[] } {
  const open = new Set(projects);
  const pins = pinned.filter((dir) => open.has(dir));
  const pinSet = new Set(pins);

  const latest = projectRecency(tabs, lastUsed);
  const live = new Set<string>();
  for (const tab of tabs) {
    const state = sessionState(tab);
    if (tab.projectDir && (state === 'running' || state === 'attention')) live.add(tab.projectDir);
  }

  const recent = [...latest.keys()]
    .filter((dir) => open.has(dir) && !pinSet.has(dir))
    .filter((dir) => live.has(dir) || now - (latest.get(dir) ?? 0) < RECENT_MS)
    .sort((a, b) => Number(live.has(b)) - Number(live.has(a)) || (latest.get(b) ?? 0) - (latest.get(a) ?? 0))
    .slice(0, RECENT_CAP);
  if (current && open.has(current) && !pinSet.has(current) && !recent.includes(current)) recent.push(current);
  return { pinned: pins, recent };
}

/** When each project was last touched: the freshest of its open sessions. */
export function projectRecency(tabs: Tab[], lastUsed: Map<string, number>): Map<string, number> {
  const latest = new Map<string, number>();
  for (const tab of tabs) {
    const dir = tab.projectDir;
    if (!dir || tab.archived || tab.kind === 'file') continue;
    const at = recencyOf(tab, tab.resumeSessionId ? lastUsed.get(tab.resumeSessionId) : undefined);
    latest.set(dir, Math.max(latest.get(dir) ?? 0, at));
  }
  return latest;
}

export interface WriteRun {
  label: string;
  count: number;
  firstIso: string | null;
  lastIso: string | null;
}

/** Consecutive writes to the same target, folded into one line with a count —
 *  six `publish_files` in a row are one thing you did, not six. */
export function groupWrites(writes: SessionStat['writes']): WriteRun[] {
  const runs: WriteRun[] = [];
  for (const w of writes) {
    const last = runs[runs.length - 1];
    if (last && last.label === w.label) {
      last.count += 1;
      last.lastIso = w.atIso ?? last.lastIso;
    } else {
      runs.push({ label: w.label, count: 1, firstIso: w.atIso, lastIso: w.atIso });
    }
  }
  return runs;
}
