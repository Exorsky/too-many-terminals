import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Image as ImageIcon, Loader2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { patchSettings, useSettings } from '@/lib/settings-store';
import * as ipc from '@/lib/ipc';
import type { ModelPolicy, ProviderMode, ProviderRouting } from '@/types';
import Switch from './ui/switch';
import { usd } from './ApprovalCard';

/** OpenRouter: the one provider the page sets up. Its models go into Qwen
 *  Code's list like any other OpenAI-compatible server's. */
export const OPENROUTER = 'https://openrouter.ai/api/v1';
export const OPENROUTER_KEY = 'OPENROUTER_API_KEY';

const MODES: { value: ProviderMode; label: string; hint: string }[] = [
  { value: 'ask', label: 'Agent asks in chat', hint: 'Before a call the agent tells you the model, what for and the cost, and waits for your yes.' },
  { value: 'app', label: 'Ask me in the app', hint: 'Each call waits for Allow on a card in the session; the row shows it like a permission prompt.' },
  { value: 'free', label: "Don't ask", hint: 'Agents call when the task needs it, within the daily limit.' },
];

const ROUTING: { value: ProviderRouting; label: string; hint: string }[] = [
  { value: 'balanced', label: 'Balanced', hint: 'OpenRouter picks, weighing price, speed and reliability: cheaper providers get most requests.' },
  { value: 'cheapest', label: 'Cheapest', hint: 'The cheapest provider first; slower ones included.' },
  { value: 'fastest', label: 'Fastest', hint: 'The fastest provider first, even when it costs more.' },
];

const button = 'h-7 px-3 rounded-sm border border-border bg-transparent text-[12.5px] text-dim cursor-pointer hover:border-border-hover hover:text-foreground disabled:opacity-40 disabled:cursor-default';

/** Per 1M tokens, the way OpenRouter shows it; images per picture. */
export function priceLine(m: ipc.CatalogModel): string {
  const per = (n: number) => `$${(n * 1e6).toFixed(n * 1e6 < 1 ? 2 : 1)}`;
  if (m.makes.includes('image') && m.imageOutput > 0) return `≈${usd(m.imageOutput * 1290)}/image`;
  return `${per(m.prompt)} in · ${per(m.completion)} out /1M`;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="py-3 border-t border-border first:border-t-0">
      <div className="text-[13.5px] text-foreground mb-2">{title}</div>
      {children}
    </section>
  );
}

function KeyRow() {
  const [status, setStatus] = useState<ipc.ProviderKeyStatus | null>(null);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    ipc.providerKeyStatus(OPENROUTER_KEY, OPENROUTER).then(setStatus).catch((e) => setError(String(e)));
  }, []);
  useEffect(load, [load]);

  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await ipc.providerKeySet(OPENROUTER_KEY, draft);
      setDraft(''); setEditing(false); setError(null); load();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const removeKey = () => {
    setBusy(true);
    ipc.providerKeyDelete(OPENROUTER_KEY).then(load).catch((e) => setError(String(e))).finally(() => setBusy(false));
  };
  const limits = status?.limits;
  return (
    <Section title="OpenRouter key">
      <div className="text-[12px] text-muted-foreground leading-relaxed mb-2">
        Kept in your system&apos;s credential store, never in a file. Agents calling with tmt ask never see it, but a
        session running on an OpenRouter model holds it. So: a key of its own, with a limit set at
        openrouter.ai/settings/keys.
      </div>
      {status?.source && !editing ? (
        <div className="flex items-center gap-2 h-[30px]">
          <span className="font-mono text-[12.5px] text-foreground">{status.mask}</span>
          <span className="text-[11.5px] text-muted-foreground">
            {status.source === 'keychain' ? 'in the credential store' : status.source === 'environment' ? `from ${OPENROUTER_KEY}` : 'in ~/.qwen/settings.json'}
          </span>
          <span className="ml-auto flex gap-2">
            <button type="button" className={button} onClick={() => setEditing(true)}>Replace</button>
            {status.source === 'keychain' && (
              <button type="button" className={cn(button, 'hover:text-destructive')} disabled={busy} onClick={removeKey}>Remove</button>
            )}
          </span>
        </div>
      ) : (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <input
            aria-label="OpenRouter key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            placeholder="sk-or-v1-…"
            onChange={(e) => setDraft(e.target.value)}
            className="flex-1 h-[30px] px-2.5 rounded-sm border border-border bg-card text-foreground text-[13px] font-mono outline-none focus:border-border-hover"
          />
          <button type="submit" className={cn(button, 'inline-flex items-center gap-1.5')} disabled={!draft.trim() || busy}>
            {busy && <Loader2 size={11} className="animate-spin" />}{busy ? 'Saving' : 'Save'}
          </button>
          {editing && <button type="button" className={button} onClick={() => setEditing(false)}>Cancel</button>}
        </form>
      )}
      {limits && (
        <div className="mt-1.5 text-[11.5px] text-muted-foreground">
          {limits.limit != null ? `Key limit $${limits.limit}${limits.reset ? ` / ${limits.reset}` : ''} · ${usd(limits.remaining ?? 0)} left` : 'No limit on this key'}
          {limits.expiresAt ? ` · expires ${limits.expiresAt.slice(0, 10)}` : ''}
          {limits.credits ? ` · balance ${usd(limits.credits.left)}` : ''}
        </div>
      )}
      {error && <div className="mt-1.5 text-[11.5px] text-destructive">{error}</div>}
    </Section>
  );
}

function CatalogDialog({ have, onAdd, onRemove, onClose }: {
  have: Set<string>;
  onAdd: (m: ipc.CatalogModel) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [adding, setAdding] = useState<Set<string>>(new Set());
  const busyWith = (m: ipc.CatalogModel, run: () => Promise<void>) => {
    setAdding((s) => new Set(s).add(m.id));
    void run().finally(() => setAdding((s) => { const n = new Set(s); n.delete(m.id); return n; }));
  };
  const [list, setList] = useState<ipc.CatalogModel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [only, setOnly] = useState<'all' | 'images' | 'tools'>('all');
  useEffect(() => { ipc.providerCatalog(OPENROUTER).then(setList).catch((e) => setError(String(e))); }, []);
  const shown = useMemo(() => {
    const q = query.toLowerCase();
    return (list ?? [])
      .filter((m) => !q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
      .filter((m) => only === 'all' || (only === 'images' ? m.makes.includes('image') : m.tools))
      .slice(0, 200);
  }, [list, query, only]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label="OpenRouter models"
        className="w-[640px] max-h-[80vh] flex flex-col rounded-md border border-border bg-background shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      >
        <div className="flex items-center gap-2 px-3 py-2.5 border-b border-border">
          <input
            autoFocus
            aria-label="Search models"
            value={query}
            placeholder="Search models…"
            onChange={(e) => setQuery(e.target.value)}
            className="flex-1 h-[30px] px-2.5 rounded-sm border border-border bg-card text-foreground text-[13px] outline-none"
          />
          <div role="radiogroup" aria-label="Show" className="flex shrink-0 rounded-sm border border-border overflow-hidden">
            {(['all', 'images', 'tools'] as const).map((f) => (
              <button
                key={f}
                type="button"
                role="radio"
                aria-checked={only === f}
                onClick={() => setOnly(f)}
                className={cn(
                  'h-[30px] px-3 border-none bg-transparent text-[12.5px] cursor-pointer font-inherit',
                  only === f ? 'bg-selected text-foreground' : 'text-dim hover:bg-hover',
                )}
              >
                {f === 'all' ? 'All' : f === 'images' ? 'Makes images' : 'Can run a session'}
              </button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto scrollbar-thin">
          {error && <div className="p-3 text-[12px] text-destructive">{error}</div>}
          {!list && !error && <div className="p-3 text-[12px] text-muted-foreground">Loading the catalog…</div>}
          {shown.map((m) => {
            const added = have.has(m.id);
            const busy = adding.has(m.id);
            return (
              // An added model is outlined in the theme's accent: it's chosen,
              // which is what the accent means everywhere else.
              <div
                key={m.id}
                data-added={added || undefined}
                className={cn(
                  'group flex items-center gap-3 h-[42px] px-3',
                  added ? 'mx-1.5 my-1 rounded-md border border-primary/70 bg-primary/[0.07]' : 'border-b border-border hover:bg-hover',
                )}
              >
                <span className="flex-1 min-w-0">
                  <span className="block truncate text-[12.5px] text-foreground">{m.name}</span>
                  <span className="block truncate font-mono text-[11px] text-muted-foreground">{m.id}</span>
                </span>
                {m.makes.includes('image') && <ImageIcon size={12} className="text-muted-foreground shrink-0" aria-label="Makes images" />}
                <span className="font-mono text-[11px] text-muted-foreground shrink-0">{priceLine(m)}</span>
                {added ? (
                  // "In list" turns into "Remove" on hover or focus: taking a
                  // model out is the only thing to do with an added one.
                  <button
                    type="button"
                    disabled={busy}
                    aria-busy={busy}
                    aria-label={`Remove ${m.name} from your list`}
                    onClick={() => busyWith(m, () => onRemove(m.id))}
                    className="inline-flex items-center justify-center gap-1 w-[76px] h-6 rounded-full border border-primary/70 bg-transparent text-[11.5px] text-foreground cursor-pointer hover:border-destructive hover:text-destructive focus-visible:border-destructive disabled:opacity-40 disabled:cursor-default shrink-0"
                  >
                    {busy ? <><Loader2 size={11} className="animate-spin" />Removing</> : (
                      <>
                        <span className="flex items-center gap-1 group-hover:hidden"><Check size={12} />In list</span>
                        <span className="hidden group-hover:inline">Remove</span>
                      </>
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    aria-busy={busy}
                    aria-label={`Add ${m.name}`}
                    onClick={() => busyWith(m, () => onAdd(m))}
                    className="inline-flex items-center justify-center w-[76px] h-6 rounded-full border border-border bg-transparent text-[11.5px] text-dim cursor-pointer hover:border-border-hover hover:text-foreground disabled:opacity-40 disabled:cursor-default shrink-0"
                  >
                    {busy ? <span className="flex items-center gap-1"><Loader2 size={11} className="animate-spin" />Adding</span> : 'Add'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <div className="px-3 py-2 border-t border-border text-[11.5px] text-muted-foreground">
          Added models go into ~/.qwen/settings.json too: those that can run a session appear in New session.
        </div>
      </div>
    </div>
  );
}

function ModelRow({ model, policy, price, onPolicy, onRemove }: {
  model: ipc.QwenModel;
  policy: ModelPolicy;
  price: string | null;
  onPolicy: (p: Partial<ModelPolicy>) => void;
  onRemove: () => void;
}) {
  const [endpoints, setEndpoints] = useState<ipc.ProviderEndpoint[] | null>(null);
  const [loading, setLoading] = useState(false);
  const loadEndpoints = () => {
    if (endpoints || loading) return;
    setLoading(true);
    ipc.providerEndpoints(OPENROUTER, model.id).then(setEndpoints).catch(() => setEndpoints([])).finally(() => setLoading(false));
  };
  return (
    <div className="flex items-center gap-2.5 h-[42px] px-2.5 border-t border-border first:border-t-0">
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-1.5 text-[12.5px] text-foreground">
          <span className="truncate">{model.name}</span>
          {policy.makesImages && <ImageIcon size={11} className="text-muted-foreground shrink-0" aria-label="Makes images" />}
        </span>
        <span className="block truncate font-mono text-[11px] text-muted-foreground">{model.id}{price ? ` · ${price}` : ''}</span>
      </span>
      <select
        aria-label={`Provider for ${model.name}`}
        value={policy.provider}
        onFocus={loadEndpoints}
        onMouseDown={loadEndpoints}
        onChange={(e) => onPolicy({ provider: e.target.value })}
        className="w-36 px-2 py-1 rounded-sm border border-border bg-card text-dim text-[11.5px] cursor-pointer hover:border-border-hover focus:outline-none font-inherit"
      >
        <option value="">Any provider</option>
        {loading && <option disabled value="__loading">Loading providers…</option>}
        {policy.provider && !endpoints?.some((e) => e.tag === policy.provider) && <option value={policy.provider}>{policy.provider}</option>}
        {endpoints?.map((e) => (
          <option key={e.tag} value={e.tag}>{e.tag}{e.quantization !== 'unknown' ? ` · ${e.quantization}` : ''}</option>
        ))}
      </select>
      <span className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
        Agents
        <Switch checked={policy.agents} onChange={(v) => onPolicy({ agents: v })} label={`Agents may call ${model.name}`} />
      </span>
      <button type="button" aria-label={`Remove ${model.name}`} onClick={onRemove} className="p-1 border-none bg-transparent text-faint cursor-pointer hover:text-destructive">
        <X size={13} />
      </button>
    </div>
  );
}

export default function ProvidersSettingsPage() {
  const settings = useSettings();
  const p = settings.providers;
  const [models, setModels] = useState<ipc.QwenModel[] | null>(null);
  const [catalog, setCatalog] = useState<Map<string, ipc.CatalogModel>>(new Map());
  const [picking, setPicking] = useState(false);
  const [spent, setSpent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadModels = useCallback(() => {
    // From the file alone: asking every server (some of them off) took seconds.
    ipc.qwenModelList().then((l) => setModels(l.filter((m) => m.baseUrl.includes('openrouter.ai')))).catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    loadModels();
    ipc.providerCatalog(OPENROUTER).then((l) => setCatalog(new Map(l.map((m) => [m.id, m])))).catch(() => {});
    ipc.providerCalls(null).then((r) => setSpent(r.spentToday)).catch(() => {});
  }, [loadModels]);

  const setProviders = (patch: Partial<typeof p>) => patchSettings({ providers: { ...p, ...patch } });
  const setPolicy = (id: string, patch: Partial<ModelPolicy>) => {
    const base: ModelPolicy = p.models[id] ?? { agents: false, provider: '', makesImages: false, tools: true };
    setProviders({ models: { ...p.models, [id]: { ...base, ...patch } } });
  };
  const add = async (m: ipc.CatalogModel) => {
    try {
      await ipc.providerAddModel({ id: m.id, name: m.name, baseUrl: OPENROUTER, envKey: OPENROUTER_KEY });
      setProviders({ models: { ...p.models, [m.id]: { agents: true, provider: '', makesImages: m.makes.includes('image'), tools: m.tools } } });
      // Shown as added at once: the list itself waits on every server answering.
      setModels((list) => [...(list ?? []), { id: m.id, name: m.name, baseUrl: OPENROUTER, up: true }]);
      loadModels();
    } catch (e) { setError(String(e)); }
  };
  const remove = async (id: string) => {
    try {
      await ipc.providerRemoveModel(id);
      const { [id]: _gone, ...rest } = p.models;
      setProviders({ models: rest });
      loadModels();
    } catch (e) { setError(String(e)); }
  };

  return (
    <div className="flex flex-col px-5 py-4 max-w-xl">
      <div className="text-[12px] text-muted-foreground leading-relaxed pb-3">
        Models from OpenRouter for two things: a session running on one (through Qwen Code), and agents calling one
        mid-task with <span className="font-mono">tmt ask</span> — a picture, a second opinion. Every call is logged
        in ~/.tmt/asks.jsonl and shown in the session&apos;s inspector.
      </div>
      <KeyRow />
      <Section title="Models">
        <div className="rounded-sm border border-border">
          {models?.map((m) => (
            <ModelRow
              key={m.id}
              model={m}
              policy={p.models[m.id] ?? { agents: false, provider: '', makesImages: false, tools: true }}
              price={catalog.get(m.id) ? priceLine(catalog.get(m.id)!) : null}
              onPolicy={(patch) => setPolicy(m.id, patch)}
              onRemove={() => void remove(m.id)}
            />
          ))}
          {models === null && !error && (
            <div className="flex items-center gap-2 h-[42px] px-2.5 text-[12px] text-muted-foreground">
              <Loader2 size={12} className="animate-spin" />Loading your models…
            </div>
          )}
          {models?.length === 0 && <div className="px-2.5 py-2 text-[12px] text-muted-foreground">No OpenRouter models yet.</div>}
          <button
            type="button"
            onClick={() => setPicking(true)}
            className="w-full h-[30px] border-0 border-t border-dashed border-border bg-transparent text-[12.5px] text-muted-foreground cursor-pointer hover:text-foreground"
          >
            + Add from the OpenRouter catalog
          </button>
        </div>
        {error && <div className="mt-1.5 text-[11.5px] text-destructive">{error}</div>}
      </Section>
      <Section title="Before an agent calls a model">
        <div role="radiogroup" aria-label="Before an agent calls a model" className="flex rounded-sm border border-border overflow-hidden w-fit">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={p.mode === m.value}
              onClick={() => setProviders({ mode: m.value })}
              className={cn(
                'h-7 px-3 border-none border-r border-border bg-transparent text-[12.5px] cursor-pointer font-inherit',
                p.mode === m.value ? 'bg-selected text-foreground' : 'text-dim hover:bg-hover',
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
        <div className="mt-1.5 text-[12px] text-muted-foreground">{MODES.find((m) => m.value === p.mode)?.hint}</div>
      </Section>
      <Section title="Which provider">
        <div role="radiogroup" aria-label="Which provider" className="flex rounded-sm border border-border overflow-hidden w-fit">
          {ROUTING.map((r) => (
            <button
              key={r.value}
              type="button"
              role="radio"
              aria-checked={(p.routing ?? 'balanced') === r.value}
              onClick={() => setProviders({ routing: r.value })}
              className={cn(
                'h-7 px-3 border-none border-r border-border bg-transparent text-[12.5px] cursor-pointer font-inherit',
                (p.routing ?? 'balanced') === r.value ? 'bg-selected text-foreground' : 'text-dim hover:bg-hover',
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
        <div className="mt-1.5 text-[12px] text-muted-foreground">
          {ROUTING.find((r) => r.value === (p.routing ?? 'balanced'))?.hint} For agents&apos; calls and sessions on OpenRouter
          models; a model with its own provider keeps it.
        </div>
      </Section>
      <Section title="Daily limit for agents">
        <div className="flex items-center gap-2">
          <span className="text-[13px] text-dim">$</span>
          <input
            aria-label="Daily limit for agents, USD"
            type="number"
            min={0}
            step={0.5}
            defaultValue={p.dailyLimitUsd}
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n >= 0) setProviders({ dailyLimitUsd: n });
              else e.target.value = String(p.dailyLimitUsd);
            }}
            className="w-20 h-[30px] px-2.5 rounded-sm border border-border bg-card text-foreground text-[13px] font-mono outline-none"
          />
          <span className="text-[12px] text-muted-foreground">
            for all agents together, by your local day{spent != null ? ` · spent today ${usd(spent)}` : ''}. 0 stops every call.
          </span>
        </div>
      </Section>
      <div className="flex items-center gap-4 py-3 border-t border-border">
        <div className="flex-1 min-w-0">
          <div className="text-[13.5px] text-foreground">Qwen sessions may call models</div>
          <div className="text-[12px] text-muted-foreground leading-relaxed">Off: only Claude sessions can use tmt ask.</div>
        </div>
        <Switch checked={p.qwenMayCall} onChange={(v) => setProviders({ qwenMayCall: v })} label="Qwen sessions may call models" />
      </div>
      {picking && <CatalogDialog have={new Set(models?.map((m) => m.id))} onAdd={add} onRemove={remove} onClose={() => setPicking(false)} />}
    </div>
  );
}
