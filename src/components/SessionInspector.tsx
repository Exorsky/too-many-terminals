import { useEffect, useState } from 'react';
import { Check, Copy, MoreHorizontal, X } from 'lucide-react';
import { compactAge, recencyOf, sessionState, STATE_LABEL, agentOf } from '@/lib/sessions';
import { AGENT_LABEL, modelShortName } from '@/lib/agents';
import * as ipc from '@/lib/ipc';
import { cn, folderName, ICON_BUTTON } from '@/lib/utils';
import type { Task, Tab } from '@/types';
import SessionActivity from './SessionActivity';
import { usd } from './ApprovalCard';
import SessionMenu, { type SessionActions } from './SessionMenu';
import { StatusDot } from './SessionsSidebar';

export interface SessionInspectorProps {
  session: Tab;
  projects: string[];
  /** Transcript mtime, for "last used" when the session was restored. */
  lastUsedAt?: number;
  linkedTasks: Task[];
  actions: SessionActions;
  onClose: () => void;
  onOpenTask: (taskId: string) => void;
  /** The transcript's write count, so the sidebar badge catches up after a restart. */
  onWritesSeen: (count: number) => void;
}

/** A section's eyebrow, in the list's own rhythm. */
function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-3 pt-4 pb-1 text-[11px] font-semibold uppercase tracking-[0.13em] text-muted-foreground">
      {children}
    </div>
  );
}

/** One `Label   value` line, with a copy button for values you paste elsewhere. */
function Fact({ label, value, display, mono }: { label: string; value: string; display?: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="group flex items-baseline gap-3 px-3 py-[3px] text-[12px]">
      <span className="w-[64px] shrink-0 text-muted-foreground">{label}</span>
      <span className={cn('flex-1 min-w-0 truncate text-dim', mono && 'font-mono text-[11.5px]')} title={value}>{display ?? value}</span>
      <button
        type="button"
        aria-label={`Copy ${label.toLowerCase()}`}
        className={cn(ICON_BUTTON, 'w-4 h-4 shrink-0 self-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100')}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }).catch(() => {});
        }}
      >
        {copied ? <Check size={10} /> : <Copy size={10} />}
      </button>
    </div>
  );
}

/** The session's details, in a panel that is closed by default and costs the
 *  terminal nothing while it is.
 *
 *  Its header is the session: status, the name you can retype in place, and
 *  ⋯ — the same `SessionMenu` the tab and the sidebar row open, so there is no
 *  third copy of the actions down here. Below it, one line of what it is,
 *  the facts you copy now and then, and what it did.
 *  See docs/features/session-workspace.md. */
export default function SessionInspector({
  session, projects, lastUsedAt, linkedTasks, actions, onClose, onOpenTask, onWritesSeen,
}: SessionInspectorProps) {
  const [draft, setDraft] = useState(session.name);
  const [now, setNow] = useState(() => Date.now());
  /** Null until the first read settles; then this session's `tmt ask` calls, newest first. */
  const [calls, setCalls] = useState<ipc.ProviderCall[] | null>(null);

  // The auto-namer can rename a session while you're looking at it.
  useEffect(() => { setDraft(session.name); }, [session.id, session.name]);

  // Read on selection and on every call this session finishes, so the list
  // and its total stay current while the panel is open.
  useEffect(() => {
    let alive = true;
    setCalls(null);
    const load = () => { ipc.providerCalls(session.id).then((res) => { if (alive) setCalls(res.calls); }); };
    load();
    const unlisten = ipc.onProviderCall((call) => { if (call.session === session.id) load(); });
    return () => { alive = false; unlisten.then((fn) => fn()); };
  }, [session.id]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== session.name) actions.rename(session.id, trimmed);
    else setDraft(session.name);
  };

  const age = compactAge(recencyOf(session, lastUsedAt), now);
  // What it is, in one line: agent · model · state · last used.
  const summary = [
    session.kind === 'claude' ? AGENT_LABEL[agentOf(session)] : 'Shell',
    session.model ? modelShortName(session.model) : null,
    STATE_LABEL[sessionState(session)],
    age ? `${age} ago` : null,
  ].filter(Boolean).join(' · ');

  return (
    <aside
      data-session-inspector
      className="flex flex-col w-[280px] shrink-0 h-full min-h-0 bg-card border-l border-border overflow-y-auto scrollbar-thin"
    >
      <div className="flex items-center gap-1.5 h-10 pl-3 pr-1.5 shrink-0 border-b border-border">
        <StatusDot tab={session} />
        {/* Retyped in place: this is where you come when the auto-generated
            title turned out wrong. It reads as text until you touch it. */}
        <input
          aria-label="Session title"
          value={draft}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); commit(); (e.target as HTMLInputElement).blur(); }
            else if (e.key === 'Escape') { e.preventDefault(); setDraft(session.name); (e.target as HTMLInputElement).blur(); }
          }}
          className="flex-1 min-w-0 h-7 px-1.5 -mx-0.5 rounded-sm bg-transparent border border-transparent hover:border-border focus:border-border-hover outline-none font-inherit text-[13px] font-semibold text-foreground truncate"
        />
        <SessionMenu tab={session} projects={projects} actions={actions} current>
          <button type="button" aria-label="Session actions" className={cn(ICON_BUTTON, 'w-6 h-6')}>
            <MoreHorizontal size={14} />
          </button>
        </SessionMenu>
        <button type="button" aria-label="Close details" title="Close details  ⌘I" className={cn(ICON_BUTTON, 'w-6 h-6')} onClick={onClose}>
          <X size={13} />
        </button>
      </div>

      <div className="px-3 pt-2 text-[12px] text-muted-foreground">{summary}</div>

      <div className="pt-2">
        {session.worktree && <Fact label="Branch" value={session.worktree.branch} mono />}
        <Fact label="Project" value={session.projectDir ?? 'Inbox'} display={session.projectDir === null ? 'Inbox' : folderName(session.projectDir)} />
        <Fact label="Folder" value={session.cwd} mono />
        {session.createdAt && <Fact label="Started" value={new Date(session.createdAt).toLocaleString()} />}
        {session.resumeSessionId && (
          <Fact label="Id" value={session.resumeSessionId} display={`${session.resumeSessionId.slice(0, 8)}…`} mono />
        )}
      </div>

      {session.kind === 'claude' && (
        <SessionActivity session={session} onWritesSeen={onWritesSeen} Label={SectionLabel} />
      )}

      {linkedTasks.length > 0 && (
        <>
          <SectionLabel>Linked To-Dos</SectionLabel>
          {linkedTasks.map((task) => (
            <button
              key={task.id}
              type="button"
              className="flex items-center gap-2 w-full px-3 py-1 shrink-0 border-none cursor-pointer bg-transparent font-inherit text-left text-[12px] text-muted-foreground hover:text-foreground hover:bg-hover"
              onClick={() => onOpenTask(task.id)}
              title={task.title}
            >
              <span aria-hidden="true" className="shrink-0 text-faint">↗</span>
              <span className={cn('truncate', task.done && 'line-through opacity-60')}>{task.title}</span>
            </button>
          ))}
        </>
      )}
      {calls && calls.length > 0 && (
        <>
          <SectionLabel>Model calls</SectionLabel>
          {calls.slice(0, 5).map((call, i) => (
            <div key={`${call.at}-${i}`} className="flex items-baseline gap-3 px-3 py-[3px] text-[12px]">
              <div className="flex-1 min-w-0">
                <div className="truncate text-dim">{call.name}</div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {call.error
                    ? <span className="text-destructive">{call.error}</span>
                    : <>{call.prompt}{call.files.length > 0 && ` · ${call.files[0]}`}</>}
                </div>
              </div>
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{usd(call.cost)}</span>
            </div>
          ))}
          {calls.length > 5 && (
            <div className="px-3 py-[3px] text-[11px] text-muted-foreground">+{calls.length - 5} more</div>
          )}
          <div className="px-3 py-[3px] text-[11px] text-muted-foreground">
            Session total ${calls.reduce((sum, c) => sum + c.cost, 0).toFixed(3)}
          </div>
        </>
      )}
      <div className="h-3 shrink-0" />
    </aside>
  );
}

