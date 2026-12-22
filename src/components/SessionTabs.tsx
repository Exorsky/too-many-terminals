import { useState } from 'react';
import { FileText, FolderTree, GitCompare, Info, ScrollText, SquareTerminal, X } from 'lucide-react';
import { agentLabel } from '@/lib/agents';
import { VIEW_MIME } from '@/lib/dnd';
import { sessionState, STATE_DOT, STATE_LABEL } from '@/lib/sessions';
import { isShown, tabsOf, VIEW_LABEL, type SessionView, type ViewAction, type ViewTab } from '@/lib/session-view';
import { shellsIn } from '@/lib/shell-tree';
import { cn, ICON_BUTTON } from '@/lib/utils';
import type { Tab } from '@/types';

const ICON: Record<Exclude<ViewTab, 'claude'>, typeof FileText> = {
  transcript: FileText, shell: SquareTerminal, changes: GitCompare, files: FolderTree, recap: ScrollText, details: Info,
};

/** The key that picks tab `i`, for its tooltip. Ctrl+1…7 are control
 *  characters in a terminal (Ctrl+4 is SIGQUIT), so elsewhere it takes Shift. */
const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);
export const tabKey = (i: number) => (IS_MAC ? `⌘${i + 1}` : `Ctrl+Shift+${i + 1}`);

/** The session's own tabs: Claude · Transcript · Shell · Changes · Files ·
 *  Recap · Details. A click shows a view, ⌥-click or a drag puts it beside
 *  Claude; both open tabs are raised. No × on a tab: these views always live
 *  here. See docs/features/session-workspace.md. */
export default function SessionTabs({ session, view, changes, dragging, onAction, onDrag, leading, trailing }: {
  session: Tab;
  view: SessionView;
  /** Changed files in the session's folder. */
  changes: number;
  /** The tab being dragged, if one is. */
  dragging: ViewTab | null;
  onAction: (action: ViewAction) => void;
  onDrag: (tab: ViewTab | null) => void;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  const tabs = tabsOf(view);
  /** Where a dragged tab would land: before this one, or last (null). */
  const [dropAt, setDropAt] = useState<{ before: ViewTab | null } | null>(null);
  const shells = shellsIn(view.shells.tree).length;
  const count: Partial<Record<ViewTab, number>> = { shell: shells, changes };
  const name = (t: ViewTab) => (t === 'claude' ? agentLabel(session) : VIEW_LABEL[t]);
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
          if (dropAt) onAction({ type: 'reorder', tab: dragging, before: dropAt.before });
          setDropAt(null);
          onDrag(null);
        }}
      >
        {tabs.map((t, i) => {
          const active = isShown(view, t);
          const Icon = t === 'claude' ? null : ICON[t];
          return (
            // A div: a <button> can't be dragged in every webview.
            <div
              key={t}
              role="tab"
              tabIndex={0}
              data-view-tab={t}
              aria-selected={active}
              aria-label={name(t)}
              title={`${name(t)}  ${tabKey(i)}${t === view.primary ? '' : `\n${IS_MAC ? '⌥' : 'Alt'}-click or drag: open beside ${name(view.primary)}`}`}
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
                'relative flex items-center gap-1.5 shrink-0 h-[26px] px-2.5 rounded-sm cursor-pointer select-none text-[12px] transition-colors',
                // Raised, not orange: the one accent is the focused terminal's.
                active ? 'bg-raised text-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-hover',
              )}
            >
              {dropAt?.before === t && line}
              {Icon
                ? <Icon size={12} className="shrink-0" />
                : <span role="img" aria-label={STATE_LABEL[sessionState(session)]} className={cn('w-[7px] h-[7px] mx-0.5 shrink-0 rounded-full box-border', STATE_DOT[sessionState(session)])} />}
              <span>{name(t)}</span>
              {!!count[t] && <span data-count className="font-mono text-[10.5px] tabular-nums text-muted-foreground">{count[t]}</span>}
            </div>
          );
        })}
        {dropAt?.before === null && <span className="relative self-stretch">{line}</span>}
      </div>
      {trailing}
      {view.split && (
        <button
          type="button"
          aria-label={`Close ${VIEW_LABEL[view.tab]}, back to one view`}
          title={`Close ${VIEW_LABEL[view.tab]}, back to one view`}
          className={cn(ICON_BUTTON, 'w-6 h-6 ml-1')}
          onClick={() => onAction({ type: 'single' })}
        >
          <X size={13} />
        </button>
      )}
    </div>
  );
}
