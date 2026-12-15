import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Circle, CircleDashed, GitFork, Loader2, MessageCircleQuestion, RotateCw, ScrollText, X } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { askPrompt, forkable, forkOf, lineBehind, nowLine, useRecap, type AskAbout, type ForkMode, type RecapPrefs } from '@/lib/recap';
import * as ipc from '@/lib/ipc';
import { useDragValue } from '@/lib/use-drag-value';
import { cn } from '@/lib/utils';
import type { Recap, RecapTopic, SessionRecap, Tab } from '@/types';
import Seam from './Seam';

// Turns of a session the user has read the recap at — an unread dot until
// they open it again after a new one. Kept for the app's run, not saved.
const seenAt = new Map<string, number>();

// Sessions whose panel is open, and how wide it is: the section remounts per
// session, and coming back to one finds the panel as you left it.
const openIn = new Set<string>();
let panelWidth = 440;

/** The tab strip's Recap section, left of Split: the current session's "now"
 *  line, a dot when there's a recap you haven't opened, the open topics. The
 *  button keeps the whole recap open in a panel right of the session, so you
 *  read it and answer in the terminal beside it. Absent when there's nothing to say — unless an
 *  explained recap can be had by opening it.
 *  See docs/features/recap.md. */
export type OnFork = (topic: RecapTopic, mode: ForkMode) => Promise<void>;

export default function RecapSection({ tab, prefs, slot, onFork, forks, onOpenFork, onAsk, onOpenTurn }: {
  tab: Tab | undefined; prefs: RecapPrefs;
  /** Where the panel goes: the window's column right of the session. */
  slot?: HTMLElement | null;
  onFork?: OnFork;
  /** Sessions forked from this tab's session, to link a forked topic to its fork. */
  forks?: Tab[];
  onOpenFork?: (tabId: string) => void;
  /** Puts a question in this session's input, not sent. */
  onAsk?: (text: string) => void;
  /** Shows a turn of this session in its transcript. */
  onOpenTurn?: (turn: number) => void;
}) {
  const [open, setOpenState] = useState(() => !!tab && openIn.has(tab.id));
  const setOpen = (next: boolean) => {
    setOpenState(next);
    if (tab) openIn[next ? 'add' : 'delete'](tab.id);
  };
  const { view, busy, error, working, reanalyze, canUpdate, update } = useRecap(tab, prefs, open);
  // Here, not in the panel: a brief can take half a minute, and closing the
  // panel meanwhile mustn't lose its error.
  const [forking, setForking] = useState<number | null>(null);
  const [forkError, setForkError] = useState<string | null>(null);
  const fork = onFork && (async (topic: RecapTopic, i: number, mode: ForkMode) => {
    setForking(i);
    setForkError(null);
    try {
      await onFork(topic, mode);
    } catch (e) {
      setForkError(String(e));
      setOpen(true);
    } finally {
      setForking(null);
    }
  });
  const covered = Math.max(view?.recap?.turns ?? 0, view?.away?.turn ?? 0);
  useEffect(() => { if (open && tab) seenAt.set(tab.id, covered); }, [open, tab, covered]);

  const line = nowLine(view, prefs);
  const explain = prefs.recapDetail === 'explain' && prefs.recapOwn !== 'never';
  if (!prefs.recapEnabled || !tab || (!line && !busy && !error && !(explain && view && view.turns > 0))) return null;
  const behind = busy ? 0 : lineBehind(view, prefs);

  const unread = covered > (seenAt.get(tab.id) ?? 0);
  const openTopics = prefs.recapTopics ? (view?.recap?.topics ?? []).filter((t) => t.status === 'open').length : 0;

  return (
    <div className="flex items-center shrink-0 min-w-0 pr-2 mr-1 border-r border-border">
      <button
        type="button"
        aria-label="Recap"
        aria-pressed={open}
        title="What this session did and where it stands"
        onClick={() => { setOpen(!open); if (!open) update(); }}
        className={cn(
          'flex items-center gap-1.5 h-7 max-w-[340px] min-w-0 px-2 rounded-sm cursor-pointer border-none font-inherit text-[12px]',
          open ? 'bg-secondary text-foreground' : 'bg-transparent text-muted-foreground hover:text-foreground hover:bg-selected',
        )}
      >
        <ScrollText size={13} className="shrink-0" />
        <span className="shrink-0 font-semibold">Recap</span>
        {unread && !open && <span role="img" aria-label="new" className="w-1.5 h-1.5 shrink-0 rounded-full bg-primary" />}
        {busy && !line ? (
          <Loader2 size={12} className="shrink-0 animate-spin" />
        ) : line ? (
          <span className="truncate text-foreground/80">{line}</span>
        ) : error ? (
          <span className="truncate text-destructive">couldn’t write one</span>
        ) : null}
        {behind > 0 && (
          <span title={`${newer(behind)} not in it yet`} className="shrink-0 font-mono text-[11px] tabular-nums">+{behind}</span>
        )}
        {openTopics > 1 && (
          <span className="shrink-0 font-mono text-[11px] tabular-nums">{openTopics} topics</span>
        )}
      </button>
      {open && slot && createPortal(
        <RecapPanel
          behind={view?.recap ? view.turns - view.recap.turns : 0}
          busy={busy} onUpdate={canUpdate ? update : undefined} onClose={() => setOpen(false)}
        >
          <RecapBody
            view={view} prefs={prefs} busy={busy} error={error} working={working} onReanalyze={reanalyze}
            // `/btw` is Claude Code's. Not mid-turn: a permission prompt can
            // come up before its hook tells us, and text would answer it.
            onAsk={onAsk && tab.kind === 'claude' && tab.agent !== 'qwen' && !working && !tab.exited
              ? (about, text) => onAsk(askPrompt(about, text, prefs.recapLanguage))
              : undefined}
            onOpenTurn={onOpenTurn}
            onFork={fork} forking={forking} forkError={forkError}
            forks={forks} onOpenFork={onOpenFork}
          />
        </RecapPanel>,
        slot,
      )}
    </div>
  );
}

const newer = (n: number) => `${n} newer ${n === 1 ? 'turn' : 'turns'}`;

/** The column right of the session: its own header, so what it lacks and
 *  Update stay in sight while you scroll. */
function RecapPanel({ behind, busy, onUpdate, onClose, children }: {
  behind: number; busy: boolean; onUpdate?: () => void; onClose: () => void; children: React.ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(panelWidth);
  const [dragging, startSeam] = useDragValue(
    (e) => (ref.current ? ref.current.getBoundingClientRect().right - e.clientX : null),
    (w) => { panelWidth = Math.min(720, Math.max(300, w)); setWidth(panelWidth); },
  );
  return (
    <>
      <Seam orientation="vertical" dragging={dragging} onStart={startSeam} className="relative shrink-0" />
      <aside ref={ref} aria-label="Session recap" style={{ width }} className="flex flex-col max-w-[45vw] min-h-0 bg-card text-[12.5px]">
        <div className="flex items-center gap-2 h-8 pl-4 pr-2 shrink-0 border-b border-border text-[11.5px] text-muted-foreground">
          <span className="font-semibold text-foreground">Recap</span>
          <span className="ml-auto flex items-center gap-1.5">
            {busy ? <><Loader2 size={11} className="animate-spin" />Writing…</> : behind > 0 && newer(behind)}
          </span>
          {onUpdate && (
            <button
              type="button"
              onClick={onUpdate}
              className="h-6 px-2 rounded-sm border border-border bg-transparent font-inherit text-[11.5px] text-foreground cursor-pointer hover:bg-selected"
            >
              Update
            </button>
          )}
          <button
            type="button"
            aria-label="Close recap"
            onClick={onClose}
            className="grid place-items-center w-6 h-6 rounded-sm border-none bg-transparent text-muted-foreground cursor-pointer hover:text-foreground hover:bg-selected"
          >
            <X size={13} />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin p-4">{children}</div>
      </aside>
      {dragging && <div className="fixed inset-0 z-50 cursor-col-resize" />}
    </>
  );
}

const LABEL = 'text-[11px] font-semibold text-muted-foreground';

export function RecapBody({ view, prefs, busy, error, working = false, onReanalyze, onAsk, onOpenTurn, onFork, forking = null, forkError = null, forks, onOpenFork }: {
  view: SessionRecap | null;
  prefs: RecapPrefs;
  busy: boolean;
  error: string | null;
  working?: boolean;
  onReanalyze: () => void;
  onAsk?: OnAsk;
  onOpenTurn?: (turn: number) => void;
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
  const writesOnOpen = prefs.recapDetail === 'explain' && prefs.recapOwn !== 'never';
  const canFork = onFork ? forkable(recap?.topics ?? []) : new Set<number>();

  return (
    <div className="flex flex-col gap-3">
      {!recap && !error && writesOnOpen && (busy || working || !away) && (
        <p className="m-0 text-muted-foreground">
          {working ? 'The agent’s turn isn’t over: it is working, or asks you something in the terminal. The recap is written when the turn ends.' : 'Reading the session…'}
        </p>
      )}
      {recap?.explained && <Explained recap={recap} onAsk={onAsk} />}
      {recap && !recap.explained && (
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
              disabled={busy || working}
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
                  <TurnRange topic={t} onOpenTurn={onOpenTurn} />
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
        </span>
      )}
    </div>
  );
}

type OnAsk = (about: AskAbout, text: string) => void;

/** An explained recap: your choice first, then how it works and what of it is
 *  proven. Each part can be asked about. */
function Explained({ recap, onAsk }: { recap: Recap; onAsk?: OnAsk }) {
  const ask = (about: AskAbout, label: string, text: string) =>
    onAsk && <AskButton label={label} onClick={() => onAsk(about, text)} />;
  return (
    <>
      <Section label="Now" action={ask('idea', 'Now', `${recap.now} ${recap.idea}`)}>
        <p className="m-0 text-foreground font-semibold">{recap.now}</p>
        {recap.idea && <p className="m-0">{recap.idea}</p>}
      </Section>
      {(recap.yours || recap.options.length > 0) && (
        <div className="border-l-2 border-primary pl-3">
          <Section
            label={recap.yours ? 'Waiting for you' : 'Your choices'}
            action={ask('choice', 'your choices', [recap.yours, ...recap.options.map((o) => o.option)].filter(Boolean).join(' / '))}
          >
            {recap.yours && <p className="m-0 text-foreground">{recap.yours}</p>}
            {recap.options.length > 0 && (
              <dl className="m-0 mt-1 flex flex-col gap-1.5">
                {recap.options.map((o, i) => (
                  <div key={i}>
                    <dt className="text-foreground font-semibold">{o.option}</dt>
                    {o.effect && <dd className="m-0">{o.effect}</dd>}
                  </div>
                ))}
              </dl>
            )}
          </Section>
        </div>
      )}
      {recap.steps.length > 0 && (
        <Section label="How it works" action={ask('steps', 'How it works', recap.steps.join(' '))}>
          <ol className="m-0 pl-5 list-decimal space-y-0.5 marker:text-muted-foreground">{recap.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        </Section>
      )}
      {recap.why && <Section label="Why this way" action={ask('why', 'Why this way', recap.why)}><p className="m-0">{recap.why}</p></Section>}
      {recap.checked.length > 0 && (
        <Section label="Verified" action={ask('checked', 'Verified', recap.checked.map((c) => c.fact).join(' '))}>
          <ul className="m-0 p-0 list-none flex flex-col gap-1">
            {recap.checked.map((c, i) => (
              <li key={i} className="flex gap-2">
                <Check size={12} className="shrink-0 mt-[3px] text-muted-foreground" />
                <span className="min-w-0">
                  {c.fact}
                  {c.proof && <Proof text={c.proof} />}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {recap.unchecked.length > 0 && (
        <Section label="Not verified" action={ask('unchecked', 'Not verified', recap.unchecked.join(' '))}>
          <ul className="m-0 p-0 list-none flex flex-col gap-1">
            {recap.unchecked.map((u, i) => (
              <li key={i} className="flex gap-2">
                <CircleDashed size={12} className="shrink-0 mt-[3px] text-muted-foreground" />
                <span className="min-w-0">{u}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

/** Where to see a fact for yourself: a web link opens, anything else (a file,
 *  a command) is there to copy. */
function Proof({ text }: { text: string }) {
  const look = 'block text-left font-mono text-[10.5px] text-muted-foreground break-all';
  if (!/^https?:\/\/\S+$/.test(text)) return <span className={cn(look, 'select-text')}>{text}</span>;
  return (
    <button type="button" onClick={() => ipc.openExternal(text)} className={cn(look, 'p-0 border-none bg-transparent underline cursor-pointer hover:text-foreground')}>
      {text}
    </button>
  );
}

/** The turns a topic spans; a click shows the first one in the transcript. */
function TurnRange({ topic: t, onOpenTurn }: { topic: RecapTopic; onOpenTurn?: (turn: number) => void }) {
  const text = t.fromTurn === t.toTurn ? `turn ${t.fromTurn}` : `turns ${t.fromTurn}–${t.toTurn}`;
  const look = 'ml-auto shrink-0 font-mono text-[10.5px] text-muted-foreground';
  if (!onOpenTurn) return <span className={look}>{text}</span>;
  return (
    <button
      type="button"
      title={`Show turn ${t.fromTurn} in the transcript`}
      onClick={() => onOpenTurn(t.fromTurn)}
      className={cn(look, 'p-0 border-none bg-transparent cursor-pointer hover:text-foreground hover:underline')}
    >
      {text}
    </button>
  );
}

function AskButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Ask about ${label}`}
      title="Put a side question (/btw) about this in the terminal, for you to edit and send"
      onClick={onClick}
      className="ml-auto flex items-center gap-1 h-5 px-1.5 rounded-sm border-none bg-transparent text-[11px] text-muted-foreground cursor-pointer hover:text-foreground hover:bg-selected"
    >
      <MessageCircleQuestion size={11} />
      Ask
    </button>
  );
}

function Section({ label, action, children }: { label: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center">
        <span className={LABEL}>{label}</span>
        {action}
      </div>
      {children}
    </div>
  );
}
