import { useRef, useState } from 'react';
import { Columns2, EyeOff, GripVertical, Pencil, Rows2, X } from 'lucide-react';
import { nearestEdge, VIEW_MIME } from '@/lib/dnd';
import { shellPtyId } from '@/lib/sessions';
import { onScreen, type Drop, type SessionView, type ViewAction, type ViewTab } from '@/lib/session-view';
import { EDGES, layoutOf, moveLeaf, rectOf, type Edge } from '@/lib/split-tree';
import { cn, ICON_BUTTON } from '@/lib/utils';
import type { Tab } from '@/types';
import { DropPreview, place, SplitSeams } from './SplitLayout';
import Terminal from './Terminal';
import ViewMenu from './ViewMenu';

const SPLIT_KEYS = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? ['⌘D', '⌘⇧D'] : ['Ctrl+Shift+D', 'Ctrl+Shift+Alt+D'];

/** The pty behind shell `n`: a shell session's own process is shell 0. */
export const shellPty = (sessionId: string, n: number) => (n === 0 ? sessionId : shellPtyId(sessionId, n));

/** Split a shell, or end it: in its header, or in the strip when it is all
 *  there is on screen. */
export function ShellActions({ n, name, onAction, onClose }: {
  n: number;
  name: string;
  onAction: (action: ViewAction) => void;
  onClose: (n: number) => void;
}) {
  // The focused shell is the one that splits, and from the keyboard that may be another.
  const split = (edge: 'right' | 'bottom') => { onAction({ type: 'focusShell', n }); onAction({ type: 'newShell', edge }); };
  return (
    <>
      <button type="button" aria-label={`Split ${name} right`} title={`New shell to the right  ${SPLIT_KEYS[0]}`} className={cn(ICON_BUTTON, 'w-5 h-5')} onClick={() => split('right')}>
        <Columns2 size={11} />
      </button>
      <button type="button" aria-label={`Split ${name} down`} title={`New shell below  ${SPLIT_KEYS[1]}`} className={cn(ICON_BUTTON, 'w-5 h-5')} onClick={() => split('bottom')}>
        <Rows2 size={11} />
      </button>
      <button type="button" aria-label={`Close ${name}`} title={n === 0 ? 'Close the session' : 'End this shell'} className={cn(ICON_BUTTON, 'w-5 h-5')} onClick={() => onClose(n)}>
        <X size={12} />
      </button>
    </>
  );
}

/** All of a session's shells, in its Shell tab: split with ⌘D / ⌘⇧D, dragged
 *  by the header onto another's edge, renamed, ended with ×.
 *
 *  A shell's header is the only row above it: the Shell view has none of its
 *  own. One shell beside other views moves the view by it; with several, the
 *  top right one has the button that takes them all off screen. A lone shell
 *  on the whole screen has no header, its buttons are in the strip.
 *
 *  Placed flat and keyed by number, whatever the splits: rearranging them, or
 *  hiding the tab, never remounts a terminal. */
export default function ShellGrid({ session, view, visible, focused, canPlace, onViewDrag, onAction, onClose }: {
  session: Tab;
  view: SessionView;
  /** The Shell tab is on screen. */
  visible: boolean;
  /** The Shell tab has the keyboard. */
  focused: boolean;
  canPlace: (tab: ViewTab, drop: Drop) => boolean;
  /** The whole view is being dragged, by its only shell's header. */
  onViewDrag: (dragging: boolean) => void;
  onAction: (action: ViewAction) => void;
  onClose: (n: number) => void;
}) {
  const { shells } = view;
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ target: number; edge: Edge } | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);

  const { leaves: placed, seams } = layoutOf(shells.tree);
  const several = placed.length > 1;
  const beside = onScreen(view).length > 1;
  const corner = [...placed].sort((a, b) => (b.rect.left + b.rect.width) - (a.rect.left + a.rect.width) || a.rect.top - b.rect.top)[0]?.id;
  const endDrag = () => { setDrag(null); setDrop(null); onViewDrag(false); };
  const landing = drag !== null && drop && shells.tree !== null
    ? rectOf(moveLeaf(shells.tree, drag, drop.target, drop.edge), drag)
    : undefined;

  return (
    <div ref={box} className="absolute inset-0">
      {[...placed].sort((a, b) => a.id - b.id).map(({ id: n, rect }) => {
        const name = shells.names[n] ?? 'Shell';
        const active = focused && shells.focused === n;
        return (
          <div
            key={n}
            data-shell={n}
            style={place(rect)}
            className="absolute flex flex-col min-w-0 min-h-0 overflow-hidden"
            onMouseDownCapture={() => onAction({ type: 'focusShell', n })}
          >
            {(several || beside) && (
            <ViewMenu tab="shell" view={view} canPlace={canPlace} onAction={onAction}>
            <div
              data-shell-header
              data-focused={active || undefined}
              draggable={renaming !== n}
              title={several ? `Drag to move ${name}` : 'Drag to move Shell'}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData(VIEW_MIME, several ? `shell:${n}` : 'shell');
                if (several) setDrag(n);
                // After the browser has started the drag: Chromium drops one
                // whose source is covered during `dragstart`.
                else setTimeout(() => onViewDrag(true));
              }}
              onDragEnd={endDrag}
              className={cn(
                'group flex items-center gap-1 h-6 shrink-0 pl-1.5 pr-1 border-b border-border bg-card text-[11.5px] select-none cursor-grab active:cursor-grabbing',
                active ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              <GripVertical size={11} className={cn('shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
              {renaming === n ? (
                <input
                  autoFocus
                  aria-label="Shell name"
                  defaultValue={name}
                  className="flex-1 min-w-0 h-5 px-1 rounded-sm border border-border-hover bg-background text-foreground text-[12px] outline-none font-inherit"
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                    if (e.key === 'Escape') { e.currentTarget.value = name; e.currentTarget.blur(); }
                  }}
                  onBlur={(e) => { onAction({ type: 'renameShell', n, name: e.currentTarget.value }); setRenaming(null); }}
                />
              ) : (
                <>
                  <span data-shell-name className="truncate" title="Double-click to rename" onDoubleClick={() => setRenaming(n)}>{name}</span>
                  <button
                    type="button"
                    aria-label={`Rename ${name}`}
                    title="Rename"
                    className={cn(ICON_BUTTON, 'w-5 h-5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100')}
                    onClick={() => setRenaming(n)}
                  >
                    <Pencil size={10} />
                  </button>
                </>
              )}
              <span className="flex items-center gap-1 ml-auto">
                {beside && n === corner && (
                  <button type="button" aria-label="Take Shell off screen" title={several ? 'Take the shells off screen; they keep running' : 'Take off screen; it keeps running'} className={cn(ICON_BUTTON, 'w-5 h-5')} onClick={() => onAction({ type: 'hide', tab: 'shell' })}>
                    <EyeOff size={11} />
                  </button>
                )}
                <ShellActions n={n} name={name} onAction={onAction} onClose={onClose} />
              </span>
            </div>
            </ViewMenu>
            )}
            <div className="relative flex-1 min-h-0">
              <Terminal tabId={shellPty(session.id, n)} isVisible={visible} focused={active} cwd={session.cwd} />
            </div>
            {/* Only mid-drag, so nothing ever sits between the pointer and a terminal. */}
            {drag !== null && drag !== n && (
              <div
                data-shell-drop={n}
                className="absolute inset-0 z-30"
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  const edge = nearestEdge(e, e.currentTarget.getBoundingClientRect(), EDGES);
                  setDrop((d) => (d?.target === n && d.edge === edge ? d : { target: n, edge }));
                }}
                onDragLeave={() => setDrop((d) => (d?.target === n ? null : d))}
                onDrop={(e) => {
                  e.preventDefault();
                  const edge = nearestEdge(e, e.currentTarget.getBoundingClientRect(), EDGES);
                  onAction({ type: 'moveShell', n: drag, target: n, edge });
                  endDrag();
                }}
              />
            )}
          </div>
        );
      })}
      <SplitSeams box={box} seams={seams} onResize={(path, frac) => onAction({ type: 'resizeShells', path, frac })} />
      {landing && <DropPreview rect={landing} />}
    </div>
  );
}
