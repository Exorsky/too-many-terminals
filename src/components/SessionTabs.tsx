import { useState } from 'react';
import { FileText, FolderTree, GitCompare, GripVertical, Info, ScrollText, SquareTerminal, X } from 'lucide-react';
import { ALT_KEY, VIEW_MIME } from '@/lib/dnd';
import { sessionState, STATE_DOT, STATE_LABEL } from '@/lib/sessions';
import { isShown, onScreen, tabsOf, type Drop, type SessionView, type ViewAction, type ViewTab } from '@/lib/session-view';
import { leavesOf } from '@/lib/split-tree';
import { cn, ICON_BUTTON } from '@/lib/utils';
import type { Tab } from '@/types';
import ViewMenu from './ViewMenu';

const ICON: Record<Exclude<ViewTab, 'claude'>, typeof FileText> = {
  transcript: FileText, shell: SquareTerminal, changes: GitCompare, files: FolderTree, recap: ScrollText, details: Info,
};

/** The key that picks tab `i`, for its tooltip. Ctrl+1…7 are control
 *  characters in a terminal (Ctrl+4 is SIGQUIT), so elsewhere it takes Shift. */
const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);
export const tabKey = (i: number) => (IS_MAC ? `⌘${i + 1}` : `Ctrl+Shift+${i + 1}`);

/** The session's own tabs: Claude · Transcript · Shell · Changes · Files ·
 *  Recap · Details. A click shows a view, ⌥-click opens it beside, a drag puts
 *  it anywhere. Every view on screen has its tab raised; the one with the
 *  keyboard also has the primary line its view has. No × on a tab: these views
 *  always live here. See docs/features/session-workspace.md. */
export default function SessionTabs({ session, view, name, changes, dragging, canPlace, onAction, onDrag, onDropped, leading, trailing }: {
  session: Tab;
  view: SessionView;
  name: (tab: ViewTab) => string;
  /** Changed files in the session's folder. */
  changes: number;
  /** The tab being dragged, if one is, by itself or by its view's header. */
  dragging: ViewTab | null;
  canPlace: (tab: ViewTab, drop: Drop) => boolean;
  onAction: (action: ViewAction) => void;
  onDrag: (tab: ViewTab | null) => void;
  /** A tab was dropped along the strip. */
  onDropped: () => void;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  const tabs = tabsOf(view);
  /** Where a dragged tab would land: before this one, or last (null). */
  const [dropAt, setDropAt] = useState<{ before: ViewTab | null } | null>(null);
  const shells = leavesOf(view.shells.tree).length;
  const count: Partial<Record<ViewTab, number>> = { shell: shells, changes };
  const several = onScreen(view).length > 1;
  const line = <span data-drop-line className="absolute -left-[2px] top-1 bottom-1 w-0.5 rounded-full bg-primary pointer-events-none" />;

  return (
    <div className="flex items-center h-9 shrink-0 px-1.5 border-b border-border bg-card">
      {leading}
      <div
        role="tablist"
        aria-label="Session views"
        className="flex items-center gap-0.5 h-full min-w-0 flex-1 overflow-x-auto scrollbar-thin"
        onDragOver={(e) => {
          if (!dragging) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          // Before the first tab whose middle is right of the pointer.
          const before = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-view-tab]')].find((el) => {
            const r = el.getBoundingClientRect();
            return e.clientX < r.left + r.width / 2;
          })?.dataset.viewTab as ViewTab | undefined;
          setDropAt((d) => (d && d.before === (before ?? null) ? d : { before: before ?? null }));
        }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropAt(null); }}
        onDrop={(e) => {
          if (!dragging) return;
          e.preventDefault();
          if (dropAt) { onAction({ type: 'reorder', tab: dragging, before: dropAt.before }); onDropped(); }
          setDropAt(null);
          onDrag(null);
        }}
      >
        {tabs.map((t, i) => {
          const active = isShown(view, t);
          const Icon = t === 'claude' ? null : ICON[t];
          return (
            <ViewMenu key={t} tab={t} view={view} canPlace={canPlace} onAction={onAction}>
            {/* A div: a <button> can't be dragged in every webview. */}
            <div
              role="tab"
              tabIndex={0}
              data-view-tab={t}
              aria-selected={active}
              aria-label={name(t)}
              title={`${name(t)}  ${tabKey(i)}\nDrag to split · ${ALT_KEY}-click to open beside`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData(VIEW_MIME, t);
                onDrag(t);
              }}
              onDragEnd={() => { setDropAt(null); onDrag(null); }}
              onClick={(e) => onAction({ type: e.altKey ? 'beside' : 'show', tab: t })}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                onAction({ type: e.altKey ? 'beside' : 'show', tab: t });
              }}
              className={cn(
                'group relative flex items-center gap-1.5 shrink-0 h-[26px] px-3 rounded-sm cursor-grab active:cursor-grabbing select-none text-[12px] transition-colors',
                active ? cn('bg-raised', several && view.focus !== t ? 'text-dim' : 'text-foreground') : 'text-muted-foreground hover:text-foreground hover:bg-hover',
              )}
            >
              {dropAt?.before === t && line}
              {several && view.focus === t && <span data-focus-tab className="absolute inset-x-1.5 bottom-0 h-0.5 rounded-full bg-primary" />}
              <GripVertical size={10} className="absolute left-px opacity-0 group-hover:opacity-100 text-muted-foreground pointer-events-none" />
              {Icon
                ? <Icon size={12} className="shrink-0" />
                : <span role="img" aria-label={STATE_LABEL[sessionState(session)]} className={cn('w-[7px] h-[7px] mx-0.5 shrink-0 rounded-full box-border', STATE_DOT[sessionState(session)])} />}
              <span>{name(t)}</span>
              {!!count[t] && <span data-count className="font-mono text-[10.5px] tabular-nums text-muted-foreground">{count[t]}</span>}
            </div>
            </ViewMenu>
          );
        })}
        {dropAt?.before === null && <span className="relative self-stretch">{line}</span>}
      </div>
      {trailing}
      {several && (
        <button
          type="button"
          aria-label={`Back to ${name(view.primary)} alone`}
          title={`Back to ${name(view.primary)} alone`}
          className={cn(ICON_BUTTON, 'w-6 h-6 ml-1')}
          onClick={() => onAction({ type: 'single' })}
        >
          <X size={13} />
        </button>
      )}
    </div>
  );
}
