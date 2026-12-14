// A session's recap: what it did and where it stands, shown in the tab strip
// left of Split. The text comes from the backend (src-tauri/src/recap.rs):
// Claude Code's own away summary, free, and our own recap from the model the
// user picked in Settings › Recap. See docs/features/recap.md.
import { useEffect, useRef, useState } from 'react';
import * as ipc from '@/lib/ipc';
import type { AppSettings, RecapTopic, SessionRecap, Tab } from '@/types';

export type RecapPrefs = Pick<AppSettings, 'recapEnabled' | 'recapUseAwaySummary' | 'recapOwn' | 'recapModel' | 'recapLanguage' | 'recapTopics'>;

/** What brought the recap up to date: opening the session, its turn ending,
 *  or opening the popover. */
export type RecapTrigger = 'open' | 'turn' | 'popover';

/** Whether to ask the model for a fresh recap now. Never mid-turn (the turn
 *  isn't over), never when nothing happened since the last one, in 'onOpen'
 *  mode not at a turn's end, and except in 'always' mode not when Claude's
 *  own summary already covers every turn. */
export function needsRefresh(view: SessionRecap, prefs: RecapPrefs, working: boolean, trigger: RecapTrigger = 'turn'): boolean {
  if (!prefs.recapEnabled || prefs.recapOwn === 'never' || working || view.turns === 0) return false;
  if (prefs.recapOwn === 'onOpen' && trigger === 'turn') return false;
  if ((view.recap?.turns ?? 0) >= view.turns) return false;
  if (prefs.recapOwn === 'always') return true;
  return !(prefs.recapUseAwaySummary && view.away && view.away.turn >= view.turns);
}

/** The one line the tab strip shows: our recap's "now", else the first
 *  sentence of Claude's own summary, else nothing (the section hides). */
export function nowLine(view: SessionRecap | null, prefs: RecapPrefs): string | null {
  if (!view) return null;
  const own = view.recap?.now?.trim();
  const away = prefs.recapUseAwaySummary ? view.away?.text.trim() : undefined;
  // The newer of the two speaks: an away summary written after our recap
  // knows more than it does.
  if (own && !(away && view.away!.turn > (view.recap?.turns ?? 0))) return own;
  if (away) return away.split(/(?<=[.!?])\s/)[0];
  return own || null;
}

/** How a topic is forked: a copy of the whole session (`--resume
 *  --fork-session`), or a fresh session started from a short brief of it. */
export type ForkMode = 'context' | 'brief';

/** The topics worth forking: every open one but the one the session is on
 *  now — forking that is just the session itself. That one is the open topic
 *  reaching furthest, and of those the one that began last: a recap draws
 *  long threads as ranges that run to the latest turn (1–23, 12–23, 21–23),
 *  and only the narrowest of them is what the last turns are about. */
export function forkable(topics: RecapTopic[]): Set<number> {
  const open = topics.map((t, i) => ({ t, i })).filter(({ t }) => t.status === 'open');
  const current = open.reduce<{ t: RecapTopic; i: number } | null>(
    (best, x) => (!best || x.t.toTurn > best.t.toTurn || (x.t.toTurn === best.t.toTurn && x.t.fromTurn > best.t.fromTurn) ? x : best),
    null,
  );
  return new Set(open.filter((x) => x !== current).map(({ i }) => i));
}

/** The first message of a fork that carries the whole session: which topic
 *  to keep to. */
export function forkPrompt(topic: RecapTopic): string {
  const turns = topic.fromTurn === topic.toTurn ? `turn ${topic.fromTurn}` : `turns ${topic.fromTurn}–${topic.toTurn}`;
  return `Continue only with the topic "${topic.title}" (${turns} of this session). Leave its other topics aside.`;
}

/** The open tab this recap topic was forked to, if any: the fork whose
 *  `fork.topic.title` equals the topic's, else — the recap model may retitle
 *  a topic between recaps, so `fromTurn` is the fallback — the one whose
 *  `fork.topic.fromTurn` equals the topic's, among forks whose title matches
 *  none of `topics` (so a fork found by title isn't claimed again by another
 *  topic starting on the same turn). A done topic has no link. */
export function forkOf(topic: RecapTopic, forks: Tab[], topics: RecapTopic[] = [topic]): Tab | undefined {
  if (topic.status !== 'open') return undefined;
  const withTopic = forks.filter((f) => f.fork?.topic);
  const titled = new Set(topics.map((t) => t.title));
  return withTopic.find((f) => f.fork!.topic!.title === topic.title)
    ?? withTopic.find((f) => !titled.has(f.fork!.topic!.title) && f.fork!.topic!.fromTurn === topic.fromTurn);
}

/** A fork made as a copy of its parent that hasn't reported an id of its own
 *  yet: spawning it must fork again (`--fork-session`), not resume the
 *  parent, and the id it holds isn't its own. */
export function isUnresolvedCopy(tab: Pick<Tab, 'fork' | 'resumeSessionId'>): boolean {
  return !!tab.fork?.copy && tab.resumeSessionId === tab.fork.from;
}

/** The session id and transcript a recap is keyed by, or null for a session
 *  that has none (a shell, a file, an agent nobody has written to yet). */
export function recapKey(tab: Tab): { sessionId: string; agent: 'claude' | 'qwen' } | null {
  if (tab.kind !== 'claude' || !tab.resumeSessionId) return null;
  // A copy that hasn't got its own id yet: that id is still its parent's.
  if (isUnresolvedCopy(tab)) return null;
  return { sessionId: tab.resumeSessionId, agent: tab.agent === 'qwen' ? 'qwen' : 'claude' };
}

// One refresh at a time per session, across remounts.
const inflight = new Set<string>();

/** The recap of `tab`, reloaded when its turn ends, refreshed by the model
 *  when `needsRefresh` says so. `reanalyze` re-reads the whole session. */
export function useRecap(tab: Tab | undefined, prefs: RecapPrefs) {
  const [view, setView] = useState<SessionRecap | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = tab ? recapKey(tab) : null;
  // A permission prompt is mid-turn too: the turn ends at idle.
  const working = tab?.status === 'working' || tab?.status === 'requires_response';

  const refresh = async (full: boolean, base: SessionRecap | null) => {
    if (!tab || !key || inflight.has(key.sessionId)) return;
    inflight.add(key.sessionId);
    setBusy(true);
    setError(null);
    try {
      const recap = await ipc.refreshRecap(tab.id, key.agent, tab.cwd, key.sessionId, prefs.recapModel, full, prefs.recapLanguage);
      setView((v) => ({ ...(v ?? base ?? { away: null, turns: recap.turns }), recap }));
    } catch (e) {
      setError(String(e));
    } finally {
      inflight.delete(key.sessionId);
      setBusy(false);
    }
  };

  // The first load after the section mounts is opening the session (it
  // remounts per session); later ones are a turn's end or a settings change.
  const opened = useRef(false);

  useEffect(() => {
    setError(null);
    if (!tab || !key || !prefs.recapEnabled) return;
    const trigger: RecapTrigger = opened.current ? 'turn' : 'open';
    opened.current = true;
    let alive = true;
    ipc.sessionRecap(tab.id, key.agent, tab.cwd, key.sessionId).then((v) => {
      if (!alive) return;
      setView(v);
      if (needsRefresh(v, prefs, working, trigger)) void refresh(false, v);
    }).catch(() => {});
    return () => { alive = false; };
    // Reloaded when the session changes and each time a turn ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab?.id, key?.sessionId, working, prefs.recapEnabled, prefs.recapOwn, prefs.recapModel]);

  return {
    view, busy, error,
    reanalyze: () => refresh(true, view),
    /** The popover opened: catch up if the recap is behind. */
    popoverOpened: () => { if (view && needsRefresh(view, prefs, working, 'popover')) void refresh(false, view); },
  };
}
