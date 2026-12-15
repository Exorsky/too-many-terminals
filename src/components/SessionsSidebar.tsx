import { Fragment, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Loader2, Lock, MoreHorizontal, Pencil, Pin, Plus } from 'lucide-react';
import { forSession, type CallRow } from '@/lib/model-calls';
import { usd } from './ApprovalCard';
import { TAB_MIME } from '@/lib/dnd';
import { useSettings } from '@/lib/settings-store';
import {
  agentOf, bySessionOrder, familyGroups, nestChildren, rowDetail, compactAge, recencyOf, sessionGroup, sessionState, STATE_DOT, STATE_LABEL,
  type SessionGroup,
} from '@/lib/sessions';
import { cn, folderName } from '@/lib/utils';
import type { SessionHistoryEntry, Tab } from '@/types';
import IssueChip, { useIssueName } from './IssueChip';
import GitBranch from './GitBranch';
import AgentTag from './AgentTag';
import SessionMenu, { type SessionActions } from './SessionMenu';
import { ALL, INBOX, ProjectMenuItems, type ProjectActions } from './ProjectRail';
import { useGitStatus } from '@/lib/git';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

export { ALL, INBOX, type NewSessionKind } from './ProjectRail';

/** A past Claude session that isn't open right now, picked to be resumed. */
export interface RecentEntry {
  dir: string;
  entry: SessionHistoryEntry;
  name: string;
  at: number;
}

/** The one status mark in the list. Four states, three of which are quiet on
 *  purpose — see `sessionState`. The slot is always rendered so names stay on
 *  one left edge whether or not anything is happening. */
export function StatusDot({ tab, size = 7 }: { tab: Tab; size?: number }) {
  const state = sessionState(tab);
  return (
    <span
      data-state={state}
      title={STATE_LABEL[state]}
      aria-label={STATE_LABEL[state]}
      className={cn('shrink-0 rounded-full box-border', STATE_DOT[state])}
      style={{ width: size, height: size }}
    />
  );
}

/** A group heading with its count: NOW 2, TODAY 6, PROJECTS. Not a button
 *  unless it collapses something — a heading that looks clickable and isn't is
 *  worse than a plain one. */
function GroupLabel({ children, count }: { children: React.ReactNode; count?: number }) {
  return (
    <div className="flex items-center gap-2 h-7 px-3 mt-3 shrink-0 select-none">
      <span className="text-[12px] font-semibold text-muted-foreground">
        {children}
      </span>
      {count !== undefined && count > 0 && (
        <span className="ml-auto text-[11px] font-mono tabular-nums text-muted-foreground">{count}</span>
      )}
    </div>
  );
}

/** One session. Name, a status dot, an age — and nothing else visible.
 *
 *  Everything you can do to a session lives in the ⋯ menu (and the same menu on
 *  right-click) — `SessionMenu`, the one the tab and the inspector open too. That's the progressive-disclosure rule
 *  in its smallest form: the row is for reading the list, not for operating on
 *  it, and a close button on every row made a 20-session list look like a
 *  control panel. */
function SessionRow({
  tab, selected, depth, showProject, projects, compact, now, lastUsedAt, agentTags, child, parentName,
  onSelect, actions,
}: {
  tab: Tab;
  selected: boolean;
  /** Sessions under a folded day sit one step in from that day's row. */
  depth: 0 | 1;
  /** The top level mixes every project, so a row says which one it's from —
   *  unless the list is already narrowed to a single project. */
  showProject: boolean;
  projects: string[];
  compact: boolean;
  now: number;
  lastUsedAt?: number;
  /** Tag every agent row with its agent — only once more than one agent is
   *  in play, so a Claude-only list stays as it was. */
  agentTags: boolean;
  /** Opened by the session just above it (`tmt start`): drawn nested under it. */
  child?: boolean;
  /** The opener's name, for a session shown away from it (another group). */
  parentName?: string;
  onSelect: (tabId: string) => void;
  actions: SessionActions;
}) {
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState(false);
  const issue = useIssueName(tab.name);

  const age = compactAge(recencyOf(tab, lastUsedAt), now);
  // One second line at most: what Claude is doing (or asking) beats where it lives.
  const asking = tab.status === 'requires_response' ? tab.statusDetail : undefined;
  const detail = rowDetail(
    tab.status === 'working' ? tab.statusDetail : asking,
    parentName,
    showProject && tab.projectDir ? folderName(tab.projectDir) : undefined,
  );
  // The branch rides on that line: which branch a session is on is the thing
  // you can't see from its name, and the mistake it catches — two sessions
  // in one repo, one on the wrong branch — is an expensive one.
  const git = useGitStatus(compact ? null : tab.cwd);

  const rowClass = cn(
    'group relative flex flex-col justify-center w-full shrink-0 h-[30px] pr-1.5 rounded-sm',
    'text-[13px] transition-colors duration-100 cursor-pointer',
    child ? (depth === 1 ? 'pl-11' : 'pl-7') : depth === 1 ? 'pl-7' : 'pl-3',
    // A session's name is the thing you scan for, so it sits a tier above its
    // own timestamp and status text rather than level with them.
    selected ? 'bg-selected text-foreground' : 'text-dim hover:text-foreground hover:bg-hover',
    tab.exited && 'opacity-55',
    (detail || git) && !compact && 'h-[42px]',
  );

  return (
    <div
      data-session-row
      data-selected={selected || undefined}
      className={rowClass}
      title={tab.cwd}
      onClick={() => onSelect(tab.id)}
      onDoubleClick={() => setEditing(true)}
      onContextMenu={(e) => { e.preventDefault(); setMenu(true); }}
      // Drag a session onto a pane's edge to split, or its middle to show it
      // there. `setData` has to run in the bubble phase, which is what a React
      // handler gives us — see PaneDropZones.test.tsx.
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(TAB_MIME, tab.id);
      }}
    >
      {selected && <span className="absolute left-0 top-1 bottom-1 w-0.5 rounded-full bg-primary" />}
      {/* The elbow from the opener's dot down to this row's: which session
          started this one, read at a glance. */}
      {child && (
        <span
          aria-hidden="true"
          className={cn('absolute top-0 h-[15px] w-[9px] border-l border-b border-faint rounded-bl-[3px]', depth === 1 ? 'left-[31px]' : 'left-[15px]')}
        />
      )}
      <div className="flex items-center gap-2 w-full">
        <StatusDot tab={tab} />
        {agentTags && tab.kind === 'claude' && <AgentTag agent={agentOf(tab)} />}
        <span data-session-name className="truncate flex-1">{issue.label}</span>
        {issue.key && <IssueChip text={issue.key} size="xs" />}
        {tab.pinned && <Pin size={10} className="shrink-0 text-muted-foreground" />}
        {/* Metadata, not a live state: muted like the pin, never a status colour. */}
        {!!tab.writes && (
          <span
            data-session-writes
            title={`${tab.writes} change${tab.writes === 1 ? '' : 's'} outside this machine — see the inspector's Activity`}
            className="shrink-0 flex items-center gap-0.5 text-[10.5px] font-mono tabular-nums text-muted-foreground"
          >
            <Pencil size={10} />{tab.writes}
          </span>
        )}
        {/* The age gives way to the ⋯ on hover rather than sitting beside it:
            two things in one 40px gutter is how a calm list turns into a
            toolbar. */}
        <span className="shrink-0 text-[11px] font-mono tabular-nums text-muted-foreground group-hover:hidden">
          {tab.exited ? 'exited' : age}
        </span>
        <SessionMenu
          tab={tab}
          projects={projects}
          actions={actions}
          current={selected}
          open={menu}
          onOpenChange={setMenu}
          editing={editing}
          onEditingChange={setEditing}
        >
          <button
            type="button"
            aria-label={`Actions for ${tab.name}`}
            className={cn(
              'hidden group-hover:flex data-[state=open]:flex items-center justify-center shrink-0',
              'w-4 h-4 rounded-sm border-none cursor-pointer bg-transparent',
              'text-muted-foreground hover:text-foreground hover:bg-selected-hover',
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <MoreHorizontal size={12} />
          </button>
        </SessionMenu>
      </div>
      {(detail || git) && !compact && (
        <div data-session-meta className="flex items-center gap-1 w-full min-w-0 pl-4 text-[11px] leading-tight text-muted-foreground">
          {asking && <Lock size={10} className="shrink-0 text-attention" />}
          {detail && <span className="truncate">{detail}</span>}
          {detail && git && <span className="shrink-0 text-faint">·</span>}
          {git && <GitBranch status={git} className="shrink min-w-0" />}
        </div>
      )}
    </div>
  );
}


/** What the sidebar is showing: every session, the Inbox, or one project
 *  (by its directory — absolute, so it can't collide with the two words). */
export function inScope(tab: Tab, scope: string): boolean {
  if (scope === ALL) return true;
  return scope === INBOX ? tab.projectDir === null : tab.projectDir === scope;
}

/** A folding heading: an older day, or Archived. */
function FoldRow({ label, count, open, onToggle }: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      className="group flex items-center gap-1.5 w-full h-[30px] px-2 shrink-0 rounded-sm border-none cursor-pointer bg-transparent font-inherit text-left text-[13px] text-dim hover:text-foreground hover:bg-hover"
      onClick={onToggle}
    >
      <ChevronRight size={12} className={cn('shrink-0 text-muted-foreground transition-transform duration-100', open && 'rotate-90')} />
      <span className="flex-1 truncate">{label}</span>
      <span className="text-[11px] font-mono tabular-nums text-muted-foreground">{count}</span>
    </button>
  );
}

/** Older days fold away; Now and Today never do. */
const FOLDED_GROUPS: { key: SessionGroup; label: string }[] = [
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'This week' },
  { key: 'earlier', label: 'Earlier' },
];

/** A project this small reads as one list — folding three sessions away
 *  behind "Earlier" only adds clicks. */
const SMALL_SCOPE = 8;

/** The session list for whatever the rail has selected: every session, the
 *  Inbox, or one project. Where you are is the rail's job, so this column is
 *  one shape in every scope — a header naming it, a way to start a session
 *  there, and the sessions grouped by when. See docs/features/terminals.md. */
/** The calls a session's agent made to other models, under its row: each
 *  one under way or recent, then the older ones as one line. Not sessions:
 *  clicking one opens the session that made it. See docs/features/providers.md. */
function ModelCallRows({ tabId, calls, depth, onSelect }: { tabId: string; calls: CallRow[]; depth: 0 | 1; onSelect: (id: string) => void }) {
  const live = calls.some((c) => c.tabId === tabId && (c.state === 'running' || c.state === 'waiting'));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), live ? 1000 : 30_000);
    return () => clearInterval(timer);
  }, [live]);
  const { shown, folded } = forSession(calls, tabId, now);
  if (!shown.length && !folded.count) return null;
  const row = cn('relative flex items-center gap-2 h-[26px] pr-1.5 rounded-sm text-[12px] cursor-pointer hover:bg-hover', depth === 1 ? 'pl-11' : 'pl-7');
  const elbow = <span aria-hidden="true" className={cn('absolute top-0 h-[13px] w-[9px] border-l border-b border-faint rounded-bl-[3px]', depth === 1 ? 'left-[31px]' : 'left-[15px]')} />;
  const secs = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const ago = (ms: number) => { const m = Math.round(ms / 60_000); return m < 1 ? 'now' : `${m}m`; };
  return (
    <>
      {shown.map((c) => (
        <div key={c.id} data-model-call={c.state} className={cn(row, c.state === 'waiting' ? 'text-foreground' : 'text-dim')} onClick={() => onSelect(tabId)}>
          {elbow}
          {c.state === 'running' && <Loader2 size={10} className="shrink-0 animate-spin text-warning" aria-label="Running" />}
          {c.state === 'waiting' && <span className="shrink-0 w-[7px] h-[7px] rounded-full bg-attention animate-pulse" aria-label="Waiting for you" />}
          {c.state === 'done' && <span className="shrink-0 w-2.5 text-[10px] text-muted-foreground" aria-label="Done">✓</span>}
          {c.state === 'failed' && <span className="shrink-0 w-2.5 text-[11px] font-semibold text-destructive" aria-label="Failed">!</span>}
          <span className="flex-1 truncate">
            {c.name}
            <span className="text-muted-foreground">
              {c.state === 'running' ? (c.makesImages ? ' · drawing' : ' · answering')
                : c.state === 'failed' ? ` · ${c.error}` : c.state === 'waiting' ? ' · wants you' : c.file ? ` · ${c.file}` : ''}
            </span>
          </span>
          <span className="shrink-0 font-mono tabular-nums text-[11px] text-muted-foreground">
            {c.state === 'running' ? secs(now - c.startedAt)
              : c.state === 'waiting' ? `≈${usd(c.cost)}`
                : c.state === 'done' ? `${usd(c.cost)} · ${ago(now - (c.endedAt ?? now))}` : ago(now - (c.endedAt ?? now))}
          </span>
        </div>
      ))}
      {folded.count > 0 && (
        <div data-model-calls-folded className={cn(row, 'text-muted-foreground')} onClick={() => onSelect(tabId)} title="See them in the session's inspector">
          {elbow}
          <span className="shrink-0 w-2.5 text-[10.5px] font-mono">{folded.count}</span>
          <span className="flex-1 truncate">model call{folded.count === 1 ? '' : 's'}</span>
          <span className="shrink-0 font-mono tabular-nums text-[11px]">{usd(folded.cost)}</span>
        </div>
      )}
    </>
  );
}

export default function SessionsSidebar({
  tabs, selectedId, projects, lastUsed, scope, pinnedProjects, actions, projectActions, onOpenNewSession, onSelect, modelCalls = [],
}: {
  tabs: Tab[];
  selectedId: string | null;
  projects: string[];
  /** Transcript mtimes by Claude session id, for the age column. */
  lastUsed: Map<string, number>;
  /** `ALL`, `INBOX`, or a project's directory — picked on the rail. */
  scope: string;
  pinnedProjects: string[];
  actions: SessionActions;
  projectActions: ProjectActions;
  /** Opens the New session dialog, pointed at this scope. */
  onOpenNewSession: () => void;
  onSelect: (tabId: string) => void;
  /** `tmt ask` calls, shown under the session that made each. */
  modelCalls?: CallRow[];
}) {
  const settings = useSettings();
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set());
  const [archiveOpen, setArchiveOpen] = useState(false);

  // Powers every age label and the day groups. 30s is plenty — these are
  // "how long", not a clock.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // A fresh scope starts with its older days folded.
  useEffect(() => { setOpenGroups(new Set()); }, [scope]);

  const order = useMemo(() => bySessionOrder(lastUsed), [lastUsed]);
  const ageOf = (tab: Tab) => (tab.resumeSessionId ? lastUsed.get(tab.resumeSessionId) : undefined);

  const all = tabs.filter((t) => t.kind !== 'file');
  const open = all.filter((t) => !t.archived);
  const sessions = all.filter((t) => inScope(t, scope)).sort(order);
  const live = sessions.filter((t) => !t.archived);
  const archived = sessions.filter((t) => t.archived);
  const families = familyGroups(live, (t) => sessionGroup(t, ageOf(t), now));
  const groupOf = (t: Tab) => families.get(t.id) ?? sessionGroup(t, ageOf(t), now);
  const inGroup = (key: SessionGroup) => live.filter((t) => groupOf(t) === key);
  const small = scope !== ALL && live.length <= SMALL_SCOPE;

  const scopeName = scope === ALL ? 'All sessions' : scope === INBOX ? 'Inbox' : folderName(scope);
  const scopeDir = scope === ALL || scope === INBOX ? null : scope;

  const rowProps = {
    projects, compact: settings.compactList, now, showProject: scope === ALL,
    agentTags: open.some((t) => t.agent === 'qwen'),
    onSelect, actions,
  };
  // A session an agent opened sits under its opener when both are in the same
  // list; otherwise its second line says who opened it.
  const nameOf = (id: string) => all.find((t) => t.id === id)?.name;
  const rows = (list: Tab[], depth: 0 | 1) => nestChildren(list).map(({ tab, child }) => (
    <Fragment key={tab.id}>
      <SessionRow
        tab={tab} selected={tab.id === selectedId} depth={depth} lastUsedAt={ageOf(tab)}
        child={child} parentName={!child && tab.parentId ? nameOf(tab.parentId) : undefined}
        {...rowProps}
      />
      {modelCalls.length > 0 && <ModelCallRows tabId={tab.id} calls={modelCalls} depth={child && depth === 0 ? 1 : depth} onSelect={onSelect} />}
    </Fragment>
  ));

  const nowRows = inGroup('now');
  const todayRows = inGroup('today');

  return (
    <div className="flex flex-col w-full h-full min-h-0 bg-card border-r border-border">
      <div data-scope-header className="flex items-center gap-1.5 h-10 pl-3 pr-1.5 shrink-0 border-b border-border">
        <span className="truncate text-[13px] font-semibold text-foreground" title={scopeDir ?? undefined}>{scopeName}</span>
        <span className="shrink-0 text-[11px] font-mono tabular-nums text-muted-foreground">{live.length}</span>
        {/* The one control that creates: dashed, like the rail's add square,
            and it says where the session will land. */}
        <button
          type="button"
          aria-label={scope === ALL ? 'New session' : `New session in ${scopeName}`}
          title={`${scope === ALL ? 'New session' : `New session in ${scopeName}`}  ⌘N`}
          className="ml-auto flex items-center justify-center w-6 h-6 shrink-0 rounded-sm border border-dashed border-border-hover bg-transparent text-primary cursor-pointer hover:bg-hover"
          onClick={onOpenNewSession}
        >
          <Plus size={13} />
        </button>
        {scope !== ALL && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Actions for ${scopeName}`}
                className="flex items-center justify-center w-6 h-6 shrink-0 rounded-sm border-none bg-transparent text-muted-foreground cursor-pointer hover:text-foreground hover:bg-hover"
              >
                <MoreHorizontal size={13} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <ProjectMenuItems dir={scopeDir} pinned={!!scopeDir && pinnedProjects.includes(scopeDir)} actions={projectActions} />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-1 pb-2 scrollbar-thin">
        {nowRows.length > 0 && (
          <>
            <GroupLabel count={nowRows.length}>Now</GroupLabel>
            {rows(nowRows, 0)}
          </>
        )}

        {todayRows.length > 0 && (
          <>
            <GroupLabel count={todayRows.length}>Today</GroupLabel>
            {rows(todayRows, 0)}
          </>
        )}

        {FOLDED_GROUPS.map(({ key, label }) => {
          const list = inGroup(key);
          if (list.length === 0) return null;
          // Open when asked, when it holds the session you're looking at, or
          // when the whole scope is small enough to read as one list.
          const isOpen = openGroups.has(key) || small || list.some((t) => t.id === selectedId);
          return (
            <div key={key} className="mt-1">
              <FoldRow
                label={label}
                count={list.length}
                open={isOpen}
                onToggle={() => setOpenGroups((prev) => {
                  const next = new Set(prev);
                  if (!next.delete(key)) next.add(key);
                  return next;
                })}
              />
              {isOpen && rows(list, 1)}
            </div>
          );
        })}

        {live.length === 0 && (
          <p className="px-3 pt-3 text-[11.5px] leading-snug text-faint">
            No sessions here yet. ⌘N starts one.
          </p>
        )}

        {/* Archived sessions are still in the workspace, so they get a group
            of their own rather than living in History — that holds
            *closed* sessions, which is a different thing. */}
        {archived.length > 0 && (
          <div className="mt-3">
            <FoldRow label="Archived" count={archived.length} open={archiveOpen} onToggle={() => setArchiveOpen((v) => !v)} />
            {archiveOpen && rows(archived, 1)}
          </div>
        )}
      </div>
    </div>
  );
}
