import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import * as ipc from '@/lib/ipc';
import { formatCompact, sessionTokens, summarize } from '@/lib/stats';
import { groupWrites } from '@/lib/rail';
import type { SessionStat, Tab } from '@/types';

function clock(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** The inspector's Activity and Tokens: what this session changed outside the
 *  machine, listed, and what it read or ran, counted — read from the
 *  transcript, so it covers the whole session, not just this launch.
 *  See docs/features/session-activity.md. */
export default function SessionActivity({ session, onWritesSeen, Label }: {
  session: Tab;
  onWritesSeen: (count: number) => void;
  Label: (props: { children: React.ReactNode }) => React.ReactElement;
}) {
  const [stat, setStat] = useState<SessionStat | null>(null);
  const sessionId = session.resumeSessionId;
  const settled = session.status !== 'working';
  const loadedFor = useRef<string | null>(null);

  // One read when the session is first shown, then one each time a turn ends.
  // Not at a turn's start, and not on each write: the transcript is still
  // growing then, and the turn's end reads it whole anyway.
  useEffect(() => {
    if (!sessionId) { setStat(null); loadedFor.current = null; return; }
    if (!settled && loadedFor.current === sessionId) return;
    loadedFor.current = sessionId;
    let live = true;
    ipc.getSessionActivity(session.cwd, sessionId)
      .then((s) => {
        if (!live) return;
        setStat(s);
        if (s) onWritesSeen(s.writes.length);
      })
      .catch(() => {});
    return () => { live = false; };
    // onWritesSeen is a fresh closure each render; the inputs below are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.cwd, sessionId, settled]);

  if (!stat) return null;
  const { cacheHitPct } = summarize([stat]);

  const runs = groupWrites(stat.writes);
  const count = stat.writes.length;

  return (
    <>
      {/* Cost first: one line, the three numbers you'd compare across sessions. */}
      <div data-session-tokens className="flex items-baseline gap-1.5 px-3 pt-3 font-mono tabular-nums text-[11.5px] text-muted-foreground">
        <span className="text-foreground">{formatCompact(sessionTokens(stat))}</span><span>tokens</span>
        <span className="text-faint">·</span>
        <span className="text-foreground">{cacheHitPct === null ? '—' : `${cacheHitPct}%`}</span><span>cache</span>
        <span className="text-faint">·</span>
        <span className="text-foreground">{stat.turns}</span><span>turns</span>
      </div>

      <Label>
        <span className="flex items-baseline">
          <span className="flex-1">Activity</span>
          <span className="font-mono tabular-nums normal-case tracking-normal font-normal">
            {count === 0 ? 'read-only' : `${count} write${count === 1 ? '' : 's'}`}
          </span>
        </span>
      </Label>
      <div data-session-activity className="px-1">
        {/* Repeats fold into one line with a count: six publishes in a row are
            one thing you did. The span of times says how long it went on. */}
        {runs.map((w, i) => (
          <div key={i} className="grid grid-cols-[40px_1fr_auto] gap-1.5 items-baseline px-2 py-[3px] rounded-sm hover:bg-hover" title={w.label}>
            <span className="font-mono tabular-nums text-[10.5px] text-muted-foreground">{clock(w.lastIso)}</span>
            <span className="min-w-0 truncate font-mono text-[11px] text-dim">
              <ArrowUpRight size={11} className="inline -mt-0.5 mr-1 text-muted-foreground" />{w.label}
            </span>
            <span className="font-mono tabular-nums text-[10.5px] text-muted-foreground">{w.count > 1 ? `×${w.count}` : ''}</span>
          </div>
        ))}
        <div className="flex gap-3 px-2 pt-1 font-mono tabular-nums text-[11px] text-muted-foreground">
          <span>{stat.reads} reads</span>
          <span>{stat.shell} shell</span>
          <span>{stat.edits} edits</span>
        </div>
      </div>
    </>
  );
}
