import { useRef, useState } from 'react';
import { nearestEdge } from '@/lib/dnd';
import { sessionState } from '@/lib/sessions';
import { isShown, tabsOf, VIEW_LABEL, viewReducer, viewRect, type SessionView, type Side, type ViewAction, type ViewTab } from '@/lib/session-view';
import { useDragValue } from '@/lib/use-drag-value';
import { cn } from '@/lib/utils';
import type { Tab } from '@/types';
import ClaudeBar from './ClaudeBar';
import Seam from './Seam';
import SessionTabs from './SessionTabs';
import ShellGrid, { DropPreview, place } from './ShellGrid';
import Terminal from './Terminal';

/** One session on screen: its tabs, the one or two views they open, and the
 *  bar that says Claude waits while it is off screen.
 *
 *  Claude's terminal and every shell stay mounted whatever is shown, so
 *  switching tabs never restarts one; a hidden one keeps the size it had. The
 *  other views mount when first opened and then stay, so a file tree keeps
 *  what you expanded. Render it keyed by session.
 *  See docs/features/session-workspace.md. */
export default function SessionWorkspace({
  session, view, active, changes, views, overClaude, claudeBar, onAction, onInterrupt, onCloseShell, leading, trailing,
}: {
  session: Tab;
  view: SessionView;
  /** Nothing covers it (Settings, To-Do, the logbook). */
  active: boolean;
  changes: number;
  views: Record<Exclude<ViewTab, 'claude' | 'shell'>, React.ReactNode>;
  /** Laid over Claude's terminal: a model call waiting for your OK. */
  overClaude?: React.ReactNode;
  /** Settings › Interface: show the bar at all. */
  claudeBar: boolean;
  onAction: (action: ViewAction) => void;
  onInterrupt: () => void;
  onCloseShell: (n: number) => void;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<ViewTab | null>(null);
  const [side, setSide] = useState<Side | null>(null);
  const seen = useRef(new Set<ViewTab>());
  const tabs = tabsOf(view);
  for (const t of tabs) if (isShown(view, t)) seen.current.add(t);

  const [resizing, startResize] = useDragValue(
    (e) => {
      const r = box.current?.getBoundingClientRect();
      if (!r) return null;
      if (view.side === 'bottom') return 1 - (e.clientY - r.top) / r.height;
      const x = (e.clientX - r.left) / r.width;
      return view.side === 'left' ? x : 1 - x;
    },
    (frac) => onAction({ type: 'resize', frac }),
  );

  // Claude's own place is left or right of the other view, never under it.
  const edges: readonly Side[] = drag === view.primary ? ['left', 'right'] : ['left', 'right', 'bottom'];
  const canPlace = drag !== null && !(drag === view.primary && view.tab === view.primary);
  const landing = canPlace && side ? viewRect(viewReducer(view, { type: 'place', tab: drag, side }), drag) : null;
  const other = viewRect(view, view.tab);
  const waiting = view.primary === 'claude' && !isShown(view, 'claude')
    && sessionState(session) === 'attention' && !session.interrupted;

  const content = (t: ViewTab) => {
    const shown = active && isShown(view, t);
    if (t === 'claude') {
      return (
        <>
          <Terminal tabId={session.id} isVisible={shown} focused={view.focus === 'claude'} onInterrupt={onInterrupt} cwd={session.cwd} />
          {view.split && view.focus === 'claude' && <span data-focus-line className="absolute inset-x-0 top-0 z-10 h-0.5 bg-primary pointer-events-none" />}
          {overClaude}
        </>
      );
    }
    if (t === 'shell') {
      return (
        <ShellGrid
          session={session} shells={view.shells} visible={shown} focused={view.focus === 'shell'} marked={view.split}
          onAction={onAction} onClose={onCloseShell}
        />
      );
    }
    return views[t];
  };

  return (
    <div className={cn('absolute inset-0 flex flex-col', !active && 'hidden')}>
      <SessionTabs
        session={session} view={view} changes={changes} dragging={drag} onAction={onAction}
        onDrag={(t) => { setDrag(t); setSide(null); }} leading={leading} trailing={trailing}
      />
      {/* `isolate`: xterm's layers carry their own z-index (the WebGL link
          canvas is z-index 2, terminal-sized, transparent); without this they
          win against a view laid over the main area, such as the project
          page, which then shows but can't be clicked. */}
      <div ref={box} data-session-views className="relative flex-1 min-h-0 isolate bg-background">
        {tabs.map((t) => {
          const mounted = t === 'claude' || (t === 'shell' ? view.shells.tree !== null : seen.current.has(t));
          if (!mounted) return null;
          const shown = isShown(view, t);
          return (
            <div
              key={t}
              role="tabpanel"
              aria-label={VIEW_LABEL[t]}
              data-view={t}
              hidden={!shown}
              style={shown ? place(viewRect(view, t)) : undefined}
              className={cn('absolute overflow-hidden', shown && 'flex flex-col', t !== 'claude' && t !== 'shell' && 'bg-card')}
              onMouseDownCapture={() => onAction({ type: 'focus', tab: t })}
            >
              {content(t)}
            </div>
          );
        })}
        {view.split && (
          <Seam
            orientation={view.side === 'bottom' ? 'horizontal' : 'vertical'}
            dragging={resizing}
            onStart={startResize}
            className="absolute"
            style={view.side === 'bottom'
              ? { top: `${other.top * 100}%`, left: 0, right: 0 }
              : { left: `${(view.side === 'left' ? other.width : other.left) * 100}%`, top: 0, bottom: 0 }}
          />
        )}
        {/* Only mid-drag, so nothing ever sits between the pointer and a terminal. */}
        {canPlace && (
          <div
            data-view-drop
            className="absolute inset-0 z-30"
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              const next = nearestEdge(e, e.currentTarget.getBoundingClientRect(), edges);
              setSide((s) => (s === next ? s : next));
            }}
            onDragLeave={() => setSide(null)}
            onDrop={(e) => {
              e.preventDefault();
              onAction({ type: 'place', tab: drag, side: nearestEdge(e, e.currentTarget.getBoundingClientRect(), edges) });
              setDrag(null);
            }}
          />
        )}
        {landing && <DropPreview rect={landing} />}
        {resizing && <div className={cn('fixed inset-0 z-50', view.side === 'bottom' ? 'cursor-row-resize' : 'cursor-col-resize')} />}
      </div>
      {claudeBar && waiting && <ClaudeBar session={session} onGo={() => onAction({ type: 'show', tab: 'claude' })} />}
    </div>
  );
}
