import { useRef, useState, type RefObject } from 'react';
import { GripVertical, X } from 'lucide-react';
import { agentLabel } from '@/lib/agents';
import { ALT_KEY, VIEW_MIME } from '@/lib/dnd';
import { sessionState } from '@/lib/sessions';
import {
  dropAt, isShown, onScreen, tabsOf, VIEW_LABEL, viewReducer, viewRect, type Drop, type SessionView, type ViewAction, type ViewTab,
} from '@/lib/session-view';
import { layoutOf, leavesOf } from '@/lib/split-tree';
import { cn, ICON_BUTTON } from '@/lib/utils';
import type { Tab } from '@/types';
import ClaudeBar from './ClaudeBar';
import SessionTabs from './SessionTabs';
import ShellGrid, { ShellActions } from './ShellGrid';
import { DropPreview, place, SplitSeams } from './SplitLayout';
import Terminal from './Terminal';
import ViewMenu from './ViewMenu';

const HINT_KEY = 'tmt.dragHintDone';
function hintDone(): boolean {
  try { return localStorage.getItem(HINT_KEY) !== null; } catch { return true; }
}

/** One session on screen: its tabs, the views they open, and the bar that says
 *  Claude waits while it is off screen.
 *
 *  Claude's terminal and every shell stay mounted whatever is shown and
 *  wherever it is, so switching or moving views never restarts one; a hidden
 *  one keeps the size it had. The other views mount when first opened and then
 *  stay, so a file tree keeps what you expanded. Render it keyed by session.
 *  See docs/features/session-workspace.md. */
export default function SessionWorkspace({
  session, view, box, active, changes, views, overClaude, claudeBar, onAction, onInterrupt, onCloseShell, leading, trailing,
}: {
  session: Tab;
  view: SessionView;
  /** Gets the content area, whose size decides what fits (`viewReducer`). */
  box: RefObject<HTMLDivElement | null>;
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
  const [drag, setDrag] = useState<ViewTab | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [hint, setHint] = useState(() => !hintDone());
  const seen = useRef(new Set<ViewTab>());
  const tabs = tabsOf(view);
  const up = onScreen(view);
  for (const t of up) seen.current.add(t);

  const name = (t: ViewTab) => (t === 'claude' ? agentLabel(session) : VIEW_LABEL[t]);
  const endDrag = () => { setDrag(null); setDrop(null); };
  const endHint = () => {
    setHint(false);
    try { localStorage.setItem(HINT_KEY, '1'); } catch { /* storage disabled: this session only */ }
  };

  /** The workspace a drop would make, or null when it is refused: what the
   *  preview draws is what the drop then does. */
  const placed = (tab: ViewTab, to: Drop): SessionView | null => {
    const next = viewReducer(view, { type: 'place', tab, drop: to }, box.current?.getBoundingClientRect());
    return next === view ? null : next;
  };
  const canPlace = (tab: ViewTab, to: Drop) => placed(tab, to) !== null;
  const pointed = (e: React.DragEvent): Drop | null => {
    const r = e.currentTarget.getBoundingClientRect();
    return dropAt(view, e.clientX - r.left, e.clientY - r.top, r);
  };
  const next = drag && drop ? placed(drag, drop) : null;
  const landing = next && drag ? viewRect(next, drag) : undefined;

  /** The one shell that is all there is on screen: it needs no header. */
  const shells = leavesOf(view.shells.tree);
  const lone = up.length === 1 && up[0] === 'shell' && shells.length === 1 ? shells[0] : null;

  const waiting = view.primary === 'claude' && !isShown(view, 'claude')
    && sessionState(session) === 'attention' && !session.interrupted;

  const content = (t: ViewTab) => {
    const shown = active && up.includes(t);
    if (t === 'claude') {
      return (
        <>
          <Terminal tabId={session.id} isVisible={shown} focused={view.focus === 'claude'} onInterrupt={onInterrupt} cwd={session.cwd} />
          {overClaude}
        </>
      );
    }
    if (t === 'shell') {
      return (
        <ShellGrid
          session={session} view={view} visible={shown} focused={view.focus === 'shell'}
          canPlace={canPlace} onViewDrag={(on) => { endDrag(); if (on) setDrag('shell'); }}
          onAction={onAction} onClose={onCloseShell}
        />
      );
    }
    return views[t];
  };

  return (
    <div className={cn('absolute inset-0 flex flex-col', !active && 'hidden')}>
      <SessionTabs
        session={session} view={view} name={name} changes={changes} dragging={drag}
        canPlace={canPlace}
        onAction={onAction} onDrag={(t) => { endDrag(); setDrag(t); }} onDropped={endHint}
        leading={leading}
        trailing={<>{trailing}{lone !== null && <ShellActions n={lone} name={view.shells.names[lone] ?? 'Shell'} onAction={onAction} onClose={onCloseShell} />}</>}
      />
      {hint && (
        <div data-drag-hint className="flex items-center gap-2 h-7 shrink-0 pl-3 pr-1.5 border-b border-border bg-card text-[11.5px] text-muted-foreground">
          <GripVertical size={11} className="shrink-0" />
          <span className="truncate">Drag a tab to a side of any view to split the screen, or {ALT_KEY}-click it to open it beside.</span>
          <button type="button" aria-label="Dismiss the tip" title="Dismiss" className={cn(ICON_BUTTON, 'w-5 h-5 ml-auto')} onClick={endHint}><X size={11} /></button>
        </div>
      )}
      {/* `isolate`: xterm's layers carry their own z-index (the WebGL link
          canvas is z-index 2, terminal-sized, transparent); without this they
          win against a view laid over the main area, such as the project
          page, which then shows but can't be clicked. */}
      <div ref={box} data-session-views className="relative flex-1 min-h-0 isolate bg-background">
        {tabs.map((t) => {
          const mounted = t === 'claude' || (t === 'shell' ? view.shells.tree !== null : seen.current.has(t));
          if (!mounted) return null;
          const rect = viewRect(view, t);
          const focused = up.length > 1 && view.focus === t;
          return (
            <div
              key={t}
              role="tabpanel"
              aria-label={VIEW_LABEL[t]}
              data-view={t}
              tabIndex={-1}
              hidden={!rect}
              style={rect && place(rect)}
              className={cn('absolute overflow-hidden outline-none', rect && 'flex flex-col', t !== 'claude' && t !== 'shell' && 'bg-card')}
              onMouseDownCapture={() => onAction({ type: 'focus', tab: t })}
            >
              {/* With several shells the focused one says so itself. */}
              {focused && !(t === 'shell' && shells.length > 1) && (
                <span data-focus-line className="absolute inset-x-0 top-0 z-10 h-0.5 bg-primary pointer-events-none" />
              )}
              {/* A shell's own header is the Shell view's. */}
              {up.length > 1 && t !== 'shell' && (
                <ViewMenu tab={t} view={view} canPlace={canPlace} onAction={onAction}>
                  <div
                    data-view-header
                    draggable
                    title={`Drag to move ${name(t)}`}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData(VIEW_MIME, t);
                      // After the browser has started the drag: Chromium drops
                      // one whose source is covered during `dragstart`.
                      setTimeout(() => setDrag(t));
                    }}
                    onDragEnd={endDrag}
                    className={cn(
                      'flex items-center gap-1 h-6 shrink-0 pl-1.5 pr-1 border-b border-border bg-card text-[11.5px] select-none cursor-grab active:cursor-grabbing',
                      focused ? 'text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    <GripVertical size={11} className="shrink-0 text-muted-foreground" />
                    <span className="truncate">{name(t)}</span>
                    <button
                      type="button"
                      aria-label={`Take ${name(t)} off screen`}
                      title={t === 'claude' ? 'Take off screen; it keeps running' : 'Take off screen'}
                      className={cn(ICON_BUTTON, 'w-5 h-5 ml-auto')}
                      onClick={() => onAction({ type: 'hide', tab: t })}
                    >
                      <X size={11} />
                    </button>
                  </div>
                </ViewMenu>
              )}
              <div className="relative flex flex-col flex-1 min-h-0">{content(t)}</div>
            </div>
          );
        })}
        <SplitSeams box={box} seams={layoutOf(view.tree).seams} onResize={(path, frac) => onAction({ type: 'resize', path, frac })} />
        {/* Only mid-drag, so nothing ever sits between the pointer and a terminal. */}
        {drag && (
          <div
            data-view-drop
            className="absolute inset-0 z-30"
            onDragOver={(e) => {
              const to = pointed(e);
              setDrop((d) => (d?.at === to?.at && d?.edge === to?.edge ? d : to));
              // Not accepting it is what shows "can't drop here".
              if (!to || !placed(drag, to)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
            }}
            onDragLeave={() => setDrop(null)}
            onDrop={(e) => {
              e.preventDefault();
              const to = pointed(e);
              if (to && placed(drag, to)) {
                onAction({ type: 'place', tab: drag, drop: to });
                endHint();
              }
              endDrag();
            }}
          />
        )}
        {landing && <DropPreview rect={landing} />}
      </div>
      {claudeBar && waiting && <ClaudeBar session={session} onGo={() => onAction({ type: 'show', tab: 'claude' })} />}
    </div>
  );
}
