import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { useUsageStats } from '@/lib/usage-store';
import { useSettings } from '@/lib/settings-store';
import * as ipc from '@/lib/ipc';
import type { Tab, UsageWindow } from '@/types';
import { formatDuration, paceFraction } from './SidebarFooter';
import { usd } from './ApprovalCard';
import { OPENROUTER, OPENROUTER_KEY } from './ProvidersSettings';

/** The title bar's usage meter: one chip per provider, each with its one
 *  number, and a panel saying where each provider stands and who uses it.
 *  See docs/features/usage-meter.md. */

const WINDOW = { session: 5 * 3600, week: 7 * 86400 } as const;

/** 0 calm, 1 near (≥70%), 2 at the limit (≥90%). */
type Level = 0 | 1 | 2;
const levelOf = (percent: number): Level => (percent >= 90 ? 2 : percent >= 70 ? 1 : 0);
const LEVEL_TEXT = ['', 'text-warning', 'text-destructive'] as const;
const LEVEL_BAR = ['bg-dim', 'bg-warning', 'bg-destructive'] as const;

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  return n >= 1000 ? `${Math.round(n / 1000)}K` : String(n);
}

/** A Claude session's window: 1M once it has held more than 200K. */
const claudeWindow = (used: number) => (used > 200_000 ? 1_000_000 : 200_000);

function Bar({ percent, level, pace, className }: { percent: number; level: Level; pace?: number; className?: string }) {
  return (
    <span className={cn('relative inline-block h-[3px] rounded-full bg-border-hover align-middle', className)}>
      <span className={cn('absolute inset-y-0 left-0 rounded-full', LEVEL_BAR[level])} style={{ width: `${Math.min(100, percent)}%` }} />
      {pace !== undefined && <span className="absolute -top-[3px] -bottom-[3px] w-px bg-foreground/55" style={{ left: `${pace * 100}%` }} />}
    </span>
  );
}

interface Budget {
  key: ipc.ProviderKeyStatus;
  spent: number;
  calls: ipc.ProviderCall[];
}

function useOpenRouter(): Budget | null {
  const [key, setKey] = useState<ipc.ProviderKeyStatus | null>(null);
  const [calls, setCalls] = useState<{ calls: ipc.ProviderCall[]; spentToday: number }>({ calls: [], spentToday: 0 });
  useEffect(() => {
    let alive = true;
    const load = () => {
      ipc.providerKeyStatus(OPENROUTER_KEY, OPENROUTER).then((k) => { if (alive) setKey(k); }).catch(() => {});
      ipc.providerCalls(null).then((r) => { if (alive) setCalls(r); }).catch(() => {});
    };
    load();
    const timer = setInterval(load, 5 * 60_000);
    const unlisten = ipc.onProviderCall(load);
    return () => { alive = false; clearInterval(timer); unlisten.then((fn) => fn()); };
  }, []);
  return key?.source ? { key, spent: calls.spentToday, calls: calls.calls } : null;
}

/** Asked every 15 s, every 3 s while the panel is open: busy/idle is what
 *  the chip is for. */
function usePoll<T>(load: () => Promise<T>, ms: number, initial: T): T {
  const [value, setValue] = useState<T>(initial);
  useEffect(() => {
    let alive = true;
    const run = () => { load().then((v) => { if (alive) setValue(v); }).catch(() => {}); };
    run();
    const timer = setInterval(run, ms);
    return () => { alive = false; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms]);
  return value;
}

interface Chip { id: string; label: string; value: string; level: Level; percent?: number }

export default function UsageMeter({ tabs, onOpenLogbook, onOpenProviders }: {
  tabs: Tab[];
  onOpenLogbook: () => void;
  onOpenProviders: () => void;
}) {
  const stats = useUsageStats();
  const settings = useSettings();
  const budget = useOpenRouter();
  const [open, setOpen] = useState(false);
  const [only, setOnly] = useState<string>('all');
  const [now, setNow] = useState(() => Date.now());
  const servers = usePoll(ipc.localServers, open ? 3000 : 15_000, [] as ipc.LocalServer[]);
  const live = tabs.filter((t) => t.kind === 'claude' && !t.exited && !t.dormant && !t.archived);
  const liveIds = live.map((t) => t.id).join(',');
  const [contexts, setContexts] = useState<Record<string, number>>({});
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!open || !liveIds) return;
    let alive = true;
    const load = () => ipc.sessionContexts(liveIds.split(',')).then((c) => { if (alive) setContexts(c); }).catch(() => {});
    load();
    const timer = setInterval(load, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [open, liveIds]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);

  // Where each Qwen session runs: an OpenRouter model, else the local server
  // whose model it names (else the only one).
  // ponytail: matched by model name; give tabs their base URL if two servers serve one model.
  const onOpenRouter = (t: Tab) => !!t.model && (t.model in settings.providers.models || t.model.includes('/'));
  const running = servers.filter((s) => s.up);
  const serverOf = (t: Tab) => servers.find((s) => s.model && t.model && s.model.toLowerCase() === t.model.toLowerCase())
    ?? (running.length === 1 ? running[0] : undefined);
  const qwenTabs = live.filter((t) => t.agent === 'qwen');
  // A server that's off matters only if a session runs on it; the rest of
  // the list (Ollama's default port, a server you start now and then) is one
  // quiet line at the bottom, not a chip.
  const shownServers = servers.filter((s) => s.up || qwenTabs.some((t) => !onOpenRouter(t) && serverOf(t) === s));
  const offServers = servers.filter((s) => !shownServers.includes(s));
  const claudeTabs = live.filter((t) => t.agent !== 'qwen');

  // The chip is the 5-hour window, the one a working day runs into; the week
  // is in the panel, and in "Needs you" once it's near.
  const chipWindow: { name: 'session' | 'week'; w: UsageWindow } | null = useMemo(
    () => (stats?.session ? { name: 'session', w: stats.session } : stats?.week ? { name: 'week', w: stats.week } : null),
    [stats],
  );

  const keyLimit = budget?.key.limits;
  const keyToday = keyLimit?.limit && keyLimit.reset === 'daily' && keyLimit.usageToday != null
    ? { used: keyLimit.usageToday, limit: keyLimit.limit } : null;
  const agentsPct = settings.providers.dailyLimitUsd > 0 ? (budget?.spent ?? 0) / settings.providers.dailyLimitUsd * 100 : 100;
  const orPct = Math.max(keyToday ? (keyToday.used / keyToday.limit) * 100 : 0, budget ? agentsPct : 0);

  const chips: Chip[] = [];
  if (chipWindow) {
    const { name, w } = chipWindow;
    chips.push({ id: 'claude', label: name === 'week' ? 'Claude week' : 'Claude 5h', value: `${w.percent}%`, level: levelOf(w.percent), percent: w.percent });
  }
  if (budget) {
    const level = levelOf(orPct);
    chips.push({ id: 'openrouter', label: 'OpenRouter', value: usd(keyToday?.used ?? budget.spent), level, percent: level ? orPct : undefined });
  }
  for (const s of shownServers) {
    const asked = qwenTabs.some((t) => serverOf(t) === s && t.status === 'working');
    chips.push({ id: s.baseUrl, label: s.name, value: !s.up ? 'off' : s.busy ? 'busy' : 'idle', level: !s.up && asked ? 2 : 0 });
  }
  if (!chips.length) return null;
  // The one that needs you first; otherwise the order above.
  const ordered = chips.map((c, i) => ({ c, i })).sort((a, b) => b.c.level - a.c.level || a.i - b.i).map((x) => x.c);
  const shown = ordered.slice(0, 3);
  const hidden = ordered.length - shown.length;

  const needs: string[] = [];
  if (stats?.session && stats.session.percent >= 90) needs.push(`Claude session window at ${stats.session.percent}%: resets in ${formatDuration((new Date(stats.session.resetsAtIso).getTime() - now) / 1000)}`);
  if (stats?.week && stats.week.percent >= 90) needs.push(`Claude week at ${stats.week.percent}%: resets in ${formatDuration((new Date(stats.week.resetsAtIso).getTime() - now) / 1000)}`);
  if (budget && orPct >= 90) needs.push(`OpenRouter at ${Math.round(orPct)}% of today's limit`);
  for (const s of shownServers) if (!s.up) needs.push(`${s.name} isn't answering, and sessions run on it`);

  const show = (id: string) => only === 'all' || only === id;
  const filters = [{ id: 'all', label: 'All' }, ...chips.map((c) => ({ id: c.id, label: c.id === 'claude' ? 'Claude' : c.label }))];
  const name = (t: Tab) => <span className="flex-1 truncate">{t.name}</span>;
  const Q = () => <span className="px-[3px] rounded-[3px] border border-border-hover text-[10.5px] leading-[14px] text-dim">Q</span>;
  const row = 'grid grid-cols-[92px_minmax(0,1fr)_100px] items-center gap-2.5 h-[30px] text-[12px]';
  const who = 'flex items-center gap-2 h-7 text-[12px] text-dim';
  const lbl = 'mt-1.5 mb-0.5 text-[11px] text-faint';

  return (
    <div ref={root} className="relative flex items-center">
      <button
        type="button"
        data-testid="usage-meter"
        aria-label="Usage"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 h-[26px] px-1 rounded-sm border-none bg-transparent font-inherit cursor-pointer hover:bg-hover"
      >
        {shown.map((c, i) => (
          <span key={c.id} className="flex items-center">
            {i > 0 && <span className="w-px h-3.5 mr-1 bg-border" aria-hidden="true" />}
            <span className={cn('flex items-center gap-1.5 px-1.5 text-[11.5px] text-muted-foreground', LEVEL_TEXT[c.level])}>
              {c.label}
              {c.percent !== undefined && <Bar percent={c.percent} level={c.level} className="w-7" />}
              <span className={cn('font-mono tabular-nums', c.level ? LEVEL_TEXT[c.level] : 'text-foreground')}>{c.value}</span>
            </span>
          </span>
        ))}
        {hidden > 0 && <span className="ml-1 px-1.5 rounded-sm border border-border text-[11px] text-muted-foreground">+{hidden}</span>}
      </button>

      {open && (
        <section
          aria-label="Usage by provider"
          className="absolute right-0 top-[calc(100%+6px)] z-50 w-[470px] max-h-[80vh] overflow-y-auto scrollbar-thin rounded-md border border-border bg-card shadow-xl"
        >
          <div className="flex items-center gap-2 px-3.5 py-2.5">
            <span className="text-[13px] text-foreground">Usage</span>
            <span className="flex-1" />
            <div role="radiogroup" aria-label="Show" className="flex rounded-sm border border-border overflow-hidden">
              {filters.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="radio"
                  aria-checked={only === f.id}
                  onClick={() => setOnly(f.id)}
                  className={cn('h-[26px] px-2.5 border-none bg-transparent text-[12px] font-inherit cursor-pointer',
                    only === f.id ? 'bg-selected text-foreground' : 'text-dim hover:bg-hover')}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {needs.length > 0 && only === 'all' && (
            <div className="px-3.5 pt-2.5 pb-3 border-t border-border">
              <div className="mb-0.5 text-[11px] text-attention">Needs you</div>
              {needs.map((n) => <div key={n} className={cn(who, 'text-foreground')}>{n}</div>)}
            </div>
          )}

          {stats && (stats.session || stats.week) && show('claude') && (
            <div className="px-3.5 pt-2.5 pb-3 border-t border-border">
              <div className="flex items-center gap-2 h-6">
                <span className="text-[13px]">Claude</span>
                <span className="px-1.5 rounded-[3px] border border-border-hover text-[10.5px] leading-[15px] text-muted-foreground">subscription</span>
              </div>
              {(['session', 'week'] as const).map((n) => {
                const w = stats[n];
                if (!w) return null;
                const lv = levelOf(w.percent);
                return (
                  <div key={n} className={row}>
                    <span className="text-muted-foreground">{n === 'session' ? 'Session · 5h' : 'Week'}</span>
                    <Bar percent={w.percent} level={lv} pace={paceFraction(w.resetsAtIso, WINDOW[n], now)} className="w-full" />
                    <span className="text-right font-mono tabular-nums">
                      <span className={LEVEL_TEXT[lv]}>{w.percent}%</span>{' '}
                      <span className="text-muted-foreground">{formatDuration((new Date(w.resetsAtIso).getTime() - now) / 1000)}</span>
                    </span>
                  </div>
                );
              })}
              {claudeTabs.length > 0 && (
                <>
                  <div className={lbl}>Sessions · context</div>
                  {claudeTabs.map((t) => {
                    const used = contexts[t.id];
                    const win = used ? claudeWindow(used) : 0;
                    const pct = used ? (used / win) * 100 : 0;
                    return (
                      <div key={t.id} className={who}>
                        {name(t)}
                        {used ? (
                          <>
                            <Bar percent={pct} level={levelOf(pct)} className="w-10" />
                            <span className={cn('w-[84px] text-right font-mono text-[11px]', levelOf(pct) ? LEVEL_TEXT[levelOf(pct)] : 'text-muted-foreground')}>
                              {tokens(used)}/{tokens(win)}
                            </span>
                          </>
                        ) : <span className="font-mono text-[11px] text-faint">—</span>}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          )}

          {budget && show('openrouter') && (
            <div className="px-3.5 pt-2.5 pb-3 border-t border-border">
              <div className="flex items-center gap-2 h-6">
                <span className="text-[13px]">OpenRouter</span>
                <span className="px-1.5 rounded-[3px] border border-border-hover text-[10.5px] leading-[15px] text-muted-foreground">key · $</span>
                <span className="flex-1" />
                <span className="font-mono text-[11px] text-muted-foreground">
                  {budget.key.mask}{budget.key.limits?.expiresAt ? ` · expires ${budget.key.limits.expiresAt.slice(0, 10)}` : ''}
                </span>
              </div>
              {keyToday && (
                <div className={row}>
                  <span className="text-muted-foreground">Key today</span>
                  <Bar percent={(keyToday.used / keyToday.limit) * 100} level={levelOf((keyToday.used / keyToday.limit) * 100)} className="w-full" />
                  <span className="text-right font-mono tabular-nums">{usd(keyToday.used)}/{usd(keyToday.limit)}</span>
                </div>
              )}
              {budget.key.limits?.credits && (() => {
                const c = budget.key.limits.credits;
                const pct = c.total > 0 ? (c.used / c.total) * 100 : 100;
                return (
                  <div className={row}>
                    <span className="text-muted-foreground">Balance</span>
                    <Bar percent={pct} level={c.left < 1 ? 2 : c.left < 5 ? 1 : 0} className="w-full" />
                    <span className="text-right font-mono tabular-nums">{usd(c.left)} left</span>
                  </div>
                );
              })()}
              <div className={row}>
                <span className="text-muted-foreground">Agents today</span>
                <Bar percent={agentsPct} level={levelOf(agentsPct)} className="w-full" />
                <span className="text-right font-mono tabular-nums">{usd(budget.spent)}/{usd(settings.providers.dailyLimitUsd)}</span>
              </div>
              <div className="text-[11px] text-faint">{keyToday ? 'key resets at midnight UTC · ' : ''}agents&apos; limit at local midnight</div>
              {budget.calls.length > 0 && (
                <>
                  <div className={lbl}>Recent calls</div>
                  {budget.calls.slice(-3).reverse().map((c) => (
                    <div key={c.at + c.model} className={who}>
                      <span className="flex-1 truncate">
                        {c.name} <span className="text-faint">·</span>{' '}
                        <span className="text-muted-foreground">{tabs.find((t) => t.id === c.session)?.name ?? 'closed session'}</span>
                      </span>
                      <span className={cn('font-mono text-[11px]', c.error ? 'text-destructive' : 'text-muted-foreground')}>
                        {c.error ? 'failed' : usd(c.cost)} · {formatDuration((now - new Date(c.at).getTime()) / 1000)}
                      </span>
                    </div>
                  ))}
                </>
              )}
              {qwenTabs.some(onOpenRouter) && (
                <>
                  <div className={lbl}>Sessions running on it</div>
                  {qwenTabs.filter(onOpenRouter).map((t) => (
                    <div key={t.id} className={who}>
                      <Q />{name(t)}
                      <span className="font-mono text-[11px] text-muted-foreground">{contexts[t.id] ? tokens(contexts[t.id]) : t.model}</span>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {shownServers.filter((s) => show(s.baseUrl)).map((s) => {
            const on = qwenTabs.filter((t) => !onOpenRouter(t) && serverOf(t) === s);
            const ctxPct = s.ctxUsed != null && s.maxContext ? (s.ctxUsed / s.maxContext) * 100 : null;
            return (
              <div key={s.baseUrl} className="px-3.5 pt-2.5 pb-3 border-t border-border">
                <div className="flex items-center gap-2 h-6">
                  <span className="text-[13px]">{s.name}</span>
                  <span className="px-1.5 rounded-[3px] border border-border-hover text-[10.5px] leading-[15px] text-muted-foreground">local server</span>
                  <span className="flex-1" />
                  <span className="font-mono text-[11px] text-muted-foreground">{s.baseUrl.replace(/^https?:\/\//, '').replace(/\/v1$/, '')}</span>
                </div>
                {!s.up ? (
                  <div className={cn(row, 'text-muted-foreground')}><span>Now</span><span>not answering</span><span /></div>
                ) : (
                  <>
                    <div className={row}>
                      <span className="text-muted-foreground">Model</span>
                      <span className="truncate">{s.model ?? '—'}{s.images && <span className="text-muted-foreground"> · images</span>}</span>
                      <span className="text-right font-mono text-muted-foreground">{s.maxContext ? `${tokens(s.maxContext)} ctx` : ''}</span>
                    </div>
                    <div className={row}>
                      <span className="text-muted-foreground">Now</span>
                      <span>{s.busy ? 'busy' : 'idle'}</span>
                      <span className="text-right font-mono text-muted-foreground">{s.busy && s.tokS ? `${Math.round(s.tokS)} t/s` : ''}</span>
                    </div>
                    {ctxPct !== null && (
                      <div className={row}>
                        <span className="text-muted-foreground">Its context</span>
                        <Bar percent={ctxPct} level={levelOf(ctxPct)} className="w-full" />
                        <span className="text-right font-mono tabular-nums">{tokens(s.ctxUsed!)}/{tokens(s.maxContext!)}</span>
                      </div>
                    )}
                  </>
                )}
                {on.length > 0 && (
                  <>
                    <div className={lbl}>Sessions on it</div>
                    {on.map((t) => (
                      <div key={t.id} className={who}>
                        <Q />{name(t)}
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {contexts[t.id] ? `${tokens(contexts[t.id])}${s.maxContext ? `/${tokens(s.maxContext)}` : ''}` : t.status === 'working' ? 'working' : 'idle'}
                        </span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            );
          })}

          {offServers.length > 0 && only === 'all' && (
            <div className="px-3.5 py-2 border-t border-border text-[11.5px] text-faint">
              Not answering: {offServers.map((s) => s.name).join(' · ')}
            </div>
          )}

          <div className="flex items-center gap-2 px-3.5 py-2.5 border-t border-border">
            <button type="button" onClick={() => { setOpen(false); onOpenLogbook(); }} className="h-7 px-3 rounded-sm border border-border bg-transparent text-[12px] text-foreground font-inherit cursor-pointer hover:border-border-hover">
              Open the logbook
            </button>
            <button type="button" onClick={() => { setOpen(false); onOpenProviders(); }} className="h-7 px-3 rounded-sm border border-border bg-transparent text-[12px] text-dim font-inherit cursor-pointer hover:border-border-hover hover:text-foreground">
              Settings › Providers
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
