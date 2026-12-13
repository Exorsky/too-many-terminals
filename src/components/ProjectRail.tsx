import { useMemo, useState } from 'react';
import {
  CheckSquare, FolderInput, FolderOpen, FolderPlus, History as HistoryIcon, Inbox, Layers, MoreHorizontal,
  Pin, PinOff, Plus, Settings, TicketCheck, X,
} from 'lucide-react';
import { monogram, projectRecency, railProjects } from '@/lib/rail';
import { sessionState, STATE_DOT, STATE_LABEL } from '@/lib/sessions';
import { cn, folderName } from '@/lib/utils';
import { projectHue, type Tab } from '@/types';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export const ALL = 'all';
export const INBOX = 'inbox';
export type NewSessionKind = 'claude' | 'shell' | 'both';

const NEW_SESSION_LABEL: Record<NewSessionKind, string> = { claude: 'Claude', shell: 'Shell', both: 'Claude + Shell' };
const NEW_SESSION_KINDS: NewSessionKind[] = ['claude', 'shell', 'both'];

/** A project's identity colour, the same hue the New session dialog and the
 *  History use for it. The Inbox has none — it's drawn as a hollow ring. */
export function hueStyle(projects: string[], dir: string | null): React.CSSProperties {
  if (dir === null) return { boxShadow: 'inset 0 0 0 1px var(--muted-foreground)' };
  return { background: `hsl(${projectHue(Math.max(0, projects.indexOf(dir)))} 60% 62%)` };
}

/** The loudest live state among some sessions: asking you beats working, and
 *  quiet shows nothing. */
export function loudest(tabs: Tab[]): 'attention' | 'running' | null {
  const states = tabs.map(sessionState);
  if (states.includes('attention')) return 'attention';
  if (states.includes('running')) return 'running';
  return null;
}

/** What a project can have done to it, for the rail's right-click and the
 *  sidebar header's ⋯ — one list, so the two can't drift apart. */
export interface ProjectActions {
  newSession: (dir: string | null, kind: NewSessionKind) => void;
  togglePin: (dir: string) => void;
  openDirectory: (dir: string) => void;
  importSession: (dir: string) => void;
  remove: (dir: string) => void;
}

/** The items of a project's menu. `dir` null is the Inbox: it can only start
 *  sessions — it has no folder to open, pin or remove. */
export function ProjectMenuItems({ dir, pinned, actions }: { dir: string | null; pinned: boolean; actions: ProjectActions }) {
  return (
    <>
      {NEW_SESSION_KINDS.map((kind) => (
        <DropdownMenuItem key={kind} onSelect={() => actions.newSession(dir, kind)}>
          <Plus size={13} /><span>New {NEW_SESSION_LABEL[kind]}</span>
        </DropdownMenuItem>
      ))}
      {dir !== null && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => actions.togglePin(dir)}>
            {pinned ? <PinOff size={13} /> : <Pin size={13} />}<span>{pinned ? 'Unpin from rail' : 'Pin to rail'}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => actions.openDirectory(dir)}><FolderOpen size={13} /><span>Open directory</span></DropdownMenuItem>
          <DropdownMenuItem onSelect={() => actions.importSession(dir)}><FolderInput size={13} /><span>Import session…</span></DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => actions.remove(dir)}><X size={13} /><span>Remove project</span></DropdownMenuItem>
        </>
      )}
    </>
  );
}

const SQUARE = 'relative flex items-center justify-center w-9 h-9 shrink-0 rounded-md border-none cursor-pointer font-inherit';
const squareState = (active: boolean) => (active
  ? 'bg-selected text-foreground'
  : 'bg-transparent text-muted-foreground hover:text-foreground hover:bg-hover');

/** The bar marking where you are: the same 2px primary edge a selected row has. */
function ActiveEdge() {
  return <span className="absolute -left-1.5 top-2 bottom-2 w-0.5 rounded-full bg-primary" />;
}

/** A live dot in a square's corner: something there is running or asking. */
function LiveDot({ state }: { state: 'attention' | 'running' | null }) {
  if (!state) return null;
  return <span className={cn('absolute right-1 top-1 w-[7px] h-[7px] rounded-full', STATE_DOT[state])} title={STATE_LABEL[state]} />;
}

/** One project's square: two letters, its hue, a live dot. Right-click for its
 *  menu, opened from a hidden anchor so a left click stays a plain switch. */
function ProjectSquare({ dir, projects, tabs, active, pinned, actions, onEnter }: {
  dir: string;
  projects: string[];
  tabs: Tab[];
  active: boolean;
  pinned: boolean;
  actions: ProjectActions;
  onEnter: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const name = folderName(dir);
  const owned = tabs.filter((t) => t.projectDir === dir && !t.archived);
  return (
    <div className="relative">
      <button
        type="button"
        data-rail-project={dir}
        aria-label={name}
        aria-current={active ? 'true' : undefined}
        title={`${name}\n${dir}`}
        className={cn(SQUARE, squareState(active), 'text-[11.5px] font-semibold tracking-[0.02em]')}
        onClick={onEnter}
        onContextMenu={(e) => { e.preventDefault(); setMenu(true); }}
      >
        {active && <ActiveEdge />}
        {monogram(name)}
        <span className="absolute left-1 bottom-1 w-[5px] h-[5px] rounded-full" style={hueStyle(projects, dir)} />
        <LiveDot state={loudest(owned)} />
      </button>
      <DropdownMenu open={menu} onOpenChange={setMenu}>
        <DropdownMenuTrigger asChild>
          <span aria-hidden="true" tabIndex={-1} className="absolute right-0 top-0 w-0 h-0" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" className="min-w-48">
          <DropdownMenuLabel className="text-[12px] text-muted-foreground font-normal truncate max-w-64">{name}</DropdownMenuLabel>
          <ProjectMenuItems dir={dir} pinned={pinned} actions={actions} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function NavSquare({ icon: Icon, label, hint, count, active, onClick }: {
  icon: typeof Inbox;
  label: string;
  hint?: string;
  count?: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      title={`${label}${count ? ` · ${count}` : ''}${hint ? `  ${hint}` : ''}`}
      className={cn(SQUARE, squareState(active))}
      onClick={onClick}
    >
      {active && <ActiveEdge />}
      <Icon size={16} />
      {!!count && (
        <span className="absolute right-0.5 top-0.5 min-w-3.5 h-3.5 px-0.5 rounded-full bg-raised font-mono tabular-nums text-[9.5px] leading-3.5 text-dim">
          {count > 99 ? '99' : count}
        </span>
      )}
    </button>
  );
}

const Divider = () => <span className="w-6 h-px my-0.5 shrink-0 bg-border" />;

/** The column at the window's left edge: where you are and where you can go.
 *
 *  Top: every session, the Inbox, then the projects worth a square — the ones
 *  you pinned, in your order, and below a hairline the ones that are live or
 *  were touched in the last few days. The rest are one click away in ⋯, so the
 *  rail never scrolls however many projects there are. Bottom: the other
 *  destinations. See docs/features/terminals.md#the-project-rail. */
export default function ProjectRail({
  projects, tabs, lastUsed, scope, onSessionsScreen, pinnedProjects, actions, onScopeChange, onAddProject,
  view, showSettings, showArchive, todoCount, onShowTodo, onShowJira, onToggleArchive, onToggleSettings,
}: {
  projects: string[];
  tabs: Tab[];
  lastUsed: Map<string, number>;
  scope: string;
  /** The session list is the screen up — otherwise no scope square is "here". */
  onSessionsScreen: boolean;
  pinnedProjects: string[];
  actions: ProjectActions;
  onScopeChange: (scope: string) => void;
  onAddProject: () => void;
  view: string;
  showSettings: boolean;
  showArchive: boolean;
  todoCount: number;
  onShowTodo: () => void;
  onShowJira?: () => void;
  onToggleArchive: () => void;
  onToggleSettings: () => void;
}) {
  // The clock only gates "recent" (days), so the render's own time is plenty.
  const now = Date.now();
  const sessions = tabs.filter((t) => t.kind !== 'file');
  const { pinned, recent } = railProjects({ projects, pinned: pinnedProjects, tabs: sessions, lastUsed, now, current: scope });
  const shown = new Set([...pinned, ...recent]);
  const recency = useMemo(() => projectRecency(sessions, lastUsed), [sessions, lastUsed]);
  const others = projects
    .filter((dir) => !shown.has(dir))
    .sort((a, b) => (recency.get(b) ?? 0) - (recency.get(a) ?? 0));
  const here = (s: string) => onSessionsScreen && scope === s;
  const open = sessions.filter((t) => !t.archived);
  const onlyView = (v: string) => view === v && !showSettings && !showArchive;

  const square = (dir: string) => (
    <ProjectSquare
      key={dir}
      dir={dir}
      projects={projects}
      tabs={open}
      active={here(dir)}
      pinned={pinnedProjects.includes(dir)}
      actions={actions}
      onEnter={() => onScopeChange(dir)}
    />
  );

  return (
    <nav aria-label="Projects" data-project-rail className="flex flex-col items-center gap-1 w-12 h-full py-2 shrink-0 bg-card border-r border-border">
      <NavSquare icon={Layers} label="All sessions" count={open.length} active={here(ALL)} onClick={() => onScopeChange(ALL)} />
      <div className="relative">
        <NavSquare icon={Inbox} label="Inbox" active={here(INBOX)} onClick={() => onScopeChange(INBOX)} />
        <LiveDot state={loudest(open.filter((t) => t.projectDir === null))} />
      </div>
      {pinned.length > 0 && <Divider />}
      {pinned.map(square)}
      {recent.length > 0 && <Divider />}
      {recent.map(square)}
      {others.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="All projects" title={`All projects · ${projects.length}`} className={cn(SQUARE, squareState(false), 'flex-col gap-0 leading-none')}>
              <MoreHorizontal size={15} />
              <span className="font-mono tabular-nums text-[9.5px]">{projects.length}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start" className="min-w-60 max-h-[70vh] overflow-y-auto">
            <DropdownMenuLabel className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">More projects · by last use</DropdownMenuLabel>
            {others.map((dir) => {
              const owned = open.filter((t) => t.projectDir === dir);
              return (
                <DropdownMenuItem key={dir} title={dir} onSelect={() => onScopeChange(dir)}>
                  <span className="w-[7px] h-[7px] rounded-full shrink-0" style={hueStyle(projects, dir)} />
                  <span className="flex-1 truncate">{folderName(dir)}</span>
                  <span className="font-mono tabular-nums text-[11px] text-muted-foreground">{owned.length || ''}</span>
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onAddProject}><FolderPlus size={13} /><span>Add a project folder…</span></DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <button
        type="button"
        aria-label="Add a project folder"
        title="Add a project folder…"
        className={cn(SQUARE, 'w-8 h-8 border border-dashed border-border-hover bg-transparent text-muted-foreground hover:text-foreground hover:bg-hover')}
        onClick={onAddProject}
      >
        <Plus size={14} />
      </button>

      <span className="flex-1" />
      <NavSquare icon={CheckSquare} label="To-Do" count={todoCount} active={onlyView('todo')} onClick={onShowTodo} />
      {onShowJira && <NavSquare icon={TicketCheck} label="My issues" active={onlyView('jira')} onClick={onShowJira} />}
      <NavSquare icon={HistoryIcon} label="History" active={showArchive} onClick={onToggleArchive} />
      <NavSquare icon={Settings} label="Settings" hint="⌘," active={showSettings} onClick={onToggleSettings} />
    </nav>
  );
}
