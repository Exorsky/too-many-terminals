import { useState } from 'react';
import { Popover } from 'radix-ui';
import { Check, ChevronDown, Circle, GitFork, Loader2, RotateCw, ScrollText } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { forkable, forkOf, nowLine, useRecap, type ForkMode, type RecapPrefs } from '@/lib/recap';
import { cn } from '@/lib/utils';
import type { Recap, RecapTopic, SessionRecap, Tab } from '@/types';

// Turns of a session the user has read the recap at — an unread dot until
// they open it again after a new one. Kept for the app's run, not saved.
const seenAt = new Map<string, number>();

/** The tab strip's Recap section, left of Split: the current session's "now"
 *  line, a dot when there's a recap you haven't opened, the open topics; one
 *  click opens the whole recap. Absent when there's nothing to say.
 *  See docs/features/recap.md. */
export type OnFork = (topic: RecapTopic, mode: ForkMode) => Promise<void>;

export default function RecapSection({ tab, prefs, onFork, forks, onOpenFork }: {
  tab: Tab | undefined; prefs: RecapPrefs; onFork?: OnFork;
  /** Sessions forked from this tab's session, to link a forked topic to its fork. */
  forks?: Tab[];
  onOpenFork?: (tabId: string) => void;
}) {
  const { view, busy, error, reanalyze, popoverOpened } = useRecap(tab, prefs);
  const [open, setOpen] = useState(false);
  // Here, not in the popover: a brief can take half a minute, and closing the
  // popover meanwhile mustn't lose its error.
  const [forking, setForking] = useState<number | null>(null);
  const [forkError, setForkError] = useState<string | null>(null);
  const fork = onFork && (async (topic: RecapTopic, i: number, mode: ForkMode) => {
    setForking(i);
    setForkError(null);
    try {
      await onFork(topic, mode);
      setOpen(false);
    } catch (e) {
      setForkError(String(e));
      setOpen(true);
    } finally {
      setForking(null);
    }
  });
  const line = nowLine(view, prefs);
  if (!prefs.recapEnabled || !tab || (!line && !busy && !error)) return null;

  const covered = Math.max(view?.recap?.turns ?? 0, view?.away?.turn ?? 0);
  const unread = covered > (seenAt.get(tab.id) ?? 0);
  const openTopics = prefs.recapTopics ? (view?.recap?.topics ?? []).filter((t) => t.status === 'open').length : 0;

  return (
    <div className="flex items-center shrink-0 min-w-0 pr-2 mr-1 border-r border-border">
      <Popover.Root
        open={open}
        onOpenChange={(next) => { setOpen(next); if (next) { seenAt.set(tab.id, covered); popoverOpened(); } }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label="Recap"
            title="What this session did and where it stands"
            className="flex items-center gap-1.5 h-7 max-w-[340px] min-w-0 px-2 rounded-sm cursor-pointer border-none bg-transparent font-inherit text-[12px] text-muted-foreground hover:text-foreground hover:bg-selected"
          >
            <ScrollText size={13} className="shrink-0" />
            <span className="shrink-0 font-semibold">Recap</span>
            {unread && !open && <span role="img" aria-label="new" className="w-1.5 h-1.5 shrink-0 rounded-full bg-primary" />}
            {busy && !line ? (
              <Loader2 size={12} className="shrink-0 animate-spin" />
            ) : line ? (
              <span className="truncate text-foreground/80">{line}</span>
            ) : (
              <span className="truncate text-destructive">couldn’t write one</span>
            )}
            {openTopics > 1 && (
              <span className="shrink-0 font-mono text-[11px] tabular-nums">{openTopics} topics</span>
            )}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            aria-label="Session recap"
            align="end"
            sideOffset={6}
            className="z-50 w-[420px] max-h-[70vh] overflow-y-auto rounded-md border border-border bg-popover text-popover-foreground shadow-lg p-4 text-[12.5px]"
          >
            <RecapBody
              view={view} prefs={prefs} busy={busy} error={error} onReanalyze={reanalyze}
              onFork={fork} forking={forking} forkError={forkError}
              forks={forks} onOpenFork={onOpenFork}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

const LABEL = 'text-[11px] font-semibold text-muted-foreground';

export function RecapBody({ view, prefs, busy, error, onReanalyze, onFork, forking = null, forkError = null, forks, onOpenFork }: {
  view: SessionRecap | null;
  prefs: RecapPrefs;
  busy: boolean;
  error: string | null;
  onReanalyze: () => void;
  onFork?: (topic: RecapTopic, index: number, mode: ForkMode) => void;
  forking?: number | null;
  forkError?: string | null;
  forks?: Tab[];
  onOpenFork?: (tabId: string) => void;
}) {
  const fork = (topic: RecapTopic, i: number, mode: ForkMode) => onFork?.(topic, i, mode);
  const forked = (t: RecapTopic) => (onOpenFork && forks ? forkOf(t, forks, recap?.topics) : undefined);
  const recap: Recap | null = view?.recap ?? null;
  const away = prefs.recapUseAwaySummary ? view?.away ?? null : null;
  // Claude's own summary is shown when it's newer than ours, or there's no ours.
  const showAway = away && (!recap || away.turn > recap.turns);
  const behind = recap && view ? view.turns - recap.turns : 0;
  const canFork = onFork ? forkable(recap?.topics ?? []) : new Set<number>();

  return (
    <div className="flex flex-col gap-3">
      {recap && (
        <>
          <Section label="Now"><p className="m-0 text-foreground">{recap.now}</p></Section>
          {recap.done.length > 0 && (
            <Section label="Done">
              <ul className="m-0 pl-4 list-disc space-y-0.5 marker:text-muted-foreground">{recap.done.map((d, i) => <li key={i}>{d}</li>)}</ul>
            </Section>
          )}
          {recap.how && <Section label="How it works"><p className="m-0">{recap.how}</p></Section>}
          {recap.yours && <Section label="From you"><p className="m-0 text-foreground">{recap.yours}</p></Section>}
        </>
      )}
      {showAway && (
        <Section label="Claude Code’s recap"><p className="m-0">{away.text}</p></Section>
      )}
      {prefs.recapTopics && prefs.recapOwn !== 'never' && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className={LABEL}>Topics</span>
            <button
              type="button"
              onClick={onReanalyze}
              disabled={busy}
              title="Read the whole session again and look for questions that drifted apart"
              className="ml-auto flex items-center gap-1 h-6 px-2 rounded-sm border border-border bg-transparent text-[11.5px] text-muted-foreground cursor-pointer hover:text-foreground hover:bg-selected disabled:opacity-50 disabled:cursor-default"
            >
              {busy ? <Loader2 size={11} className="animate-spin" /> : <RotateCw size={11} />}
              Reanalyze
            </button>
          </div>
          {(recap?.topics ?? []).length === 0 ? (
            <span className="text-muted-foreground">{busy ? 'Reading the session…' : 'One thread so far.'}</span>
          ) : (
            <ul className="m-0 p-0 list-none flex flex-col gap-1">
              {recap!.topics.map((t, i) => {
                const f = forked(t);
                return (
                <li key={i} className="flex items-center gap-2">
                  {t.status === 'done'
                    ? <Check size={12} className="shrink-0 text-muted-foreground" />
                    : <Circle size={9} className="shrink-0 mx-[1.5px] text-primary fill-primary" />}
                  <span className={cn('truncate', t.status === 'done' && 'text-muted-foreground')}>{t.title}</span>
                  <span className="ml-auto shrink-0 font-mono text-[10.5px] text-muted-foreground">
                    {t.fromTurn === t.toTurn ? `turn ${t.fromTurn}` : `turns ${t.fromTurn}–${t.toTurn}`}
                  </span>
                  {f ? (
                    <button
                      type="button"
                      aria-label={`Open the fork of ${t.title}`}
                      title="Open the session this topic was forked to"
                      onClick={() => onOpenFork?.(f.id)}
                      className="shrink-0 flex items-center gap-0.5 h-5 px-1.5 rounded-sm border border-border bg-transparent text-[11px] text-muted-foreground cursor-pointer hover:text-foreground hover:bg-selected"
                    >
                      <GitFork size={10} />
                      <span className="max-w-[14ch] truncate">{f.name}</span>
                    </button>
                  ) : canFork.has(i) ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`Fork ${t.title}`}
                          title="Take this topic to a session of its own"
                          disabled={forking !== null}
                          className="shrink-0 flex items-center gap-0.5 h-5 px-1.5 rounded-sm border border-border bg-transparent text-[11px] text-muted-foreground cursor-pointer hover:text-foreground hover:bg-selected disabled:opacity-50 disabled:cursor-default"
                        >
                          {forking === i ? <Loader2 size={10} className="animate-spin" /> : <GitFork size={10} />}
                          Fork
                          <ChevronDown size={9} />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" sideOffset={4} className="w-72">
                        {/* Whole first: judged on real sessions it continued a topic
                            far better (19/30 vs 11-13/30); the brief costs 2-7x less. */}
                        <DropdownMenuItem onClick={() => void fork(t, i, 'context')}>
                          <div className="flex flex-col">
                            <span>With the whole session</span>
                            <span className="text-[11px] text-muted-foreground">A copy of everything so far. Knows every detail; each turn re-reads all of it.</span>
                          </div>
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => void fork(t, i, 'brief')}>
                          <div className="flex flex-col">
                            <span>From a short brief</span>
                            <span className="text-[11px] text-muted-foreground">A fresh session from a handover the recap model writes. Several times cheaper, knows less — for a session near its context limit.</span>
                          </div>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {forking !== null && <span className="text-muted-foreground">Writing the brief…</span>}
      {(error || forkError) && <p role="alert" className="m-0 text-destructive">{forkError ?? error}</p>}
      {recap && (
        <span className="font-mono text-[10.5px] text-muted-foreground">
          {recap.model} · {recap.turns} {recap.turns === 1 ? 'turn' : 'turns'}
          {behind > 0 && ` · ${behind} newer ${behind === 1 ? 'turn' : 'turns'} not in it yet`}
        </span>
      )}
    </div>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className={LABEL}>{label}</span>
      {children}
    </div>
  );
}
