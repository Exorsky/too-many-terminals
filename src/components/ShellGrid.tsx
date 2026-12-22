import { useRef, useState } from 'react';
import { Columns2, Pencil, Rows2, X } from 'lucide-react';
import { nearestEdge, VIEW_MIME } from '@/lib/dnd';
import { shellPtyId } from '@/lib/sessions';
import type { SessionView, ViewAction } from '@/lib/session-view';
import { moveShell, shellLayout, type Edge, type Rect, type ShellSeam } from '@/lib/shell-tree';
import { useDragValue } from '@/lib/use-drag-value';
import { cn, ICON_BUTTON } from '@/lib/utils';
import type { Tab } from '@/types';
import Seam from './Seam';
import Terminal from './Terminal';

const SPLIT_KEYS = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? ['⌘D', '⌘⇧D'] : ['Ctrl+Shift+D', 'Ctrl+Shift+Alt+D'];

const EDGES = ['left', 'right', 'top', 'bottom'] as const;

/** A rect of fractions, as CSS. */
export const place = (r: Rect) => ({
  left: `${r.left * 100}%`, top: `${r.top * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%`,
});

/** The exact box a drop will make: never a hint in words. */
export function DropPreview({ rect }: { rect: Rect }) {
  return <div data-drop-preview className="absolute z-40 bg-primary/12 border border-primary pointer-events-none" style={place(rect)} />;
}

/** The pty behind shell `n`: a shell session's own process is shell 0. */
export const shellPty = (sessionId: string, n: number) => (n === 0 ? sessionId : shellPtyId(sessionId, n));

/** All of a session's shells, in its Shell tab: split with ⌘D / ⌘⇧D, dragged
 *  by the header onto another's edge, renamed, ended with ×.
 *
 *  Placed flat and keyed by number, whatever the splits: rearranging them, or
 *  hiding the tab, never remounts a terminal. */
export default function ShellGrid({ session, shells, visible, focused, marked, onAction, onClose }: {
  session: Tab;
  shells: SessionView['shells'];
  /** The Shell tab is on screen. */
  visible: boolean;
  /** The Shell tab has the keyboard. */
  focused: boolean;
  /** Another terminal is beside this tab, so even a lone shell says it has the keyboard. */
  marked: boolean;
  onAction: (action: ViewAction) => void;
  onClose: (n: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ target: number; edge: Edge } | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [seam, setSeam] = useState<ShellSeam | null>(null);
  const [resizing, startResize] = useDragValue(
    (e) => {
      const r = box.current?.getBoundingClientRect();
      if (!r || !seam) return null;
      return seam.dir === 'row'
        ? ((e.clientX - r.left) / r.width - seam.within.left) / seam.within.width
        : ((e.clientY - r.top) / r.height - seam.within.top) / seam.within.height;
    },
    (frac) => { if (seam) onAction({ type: 'resizeShells', path: seam.path, frac }); },
  );

  const { shells: placed, seams } = shellLayout(shells.tree);
  const endDrag = () => { setDrag(null); setDrop(null); };
  const landing = drag !== null && drop && shells.tree !== null
    ? shellLayout(moveShell(shells.tree, drag, drop.target, drop.edge)).shells.find((s) => s.n === drag)?.rect
    : undefined;

  return (
    <div ref={box} className="absolute inset-0">
      {[...placed].sort((a, b) => a.n - b.n).map(({ n, rect }) => {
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
            {active && (marked || placed.length > 1) && <span data-focus-line className="absolute inset-x-0 top-0 z-10 h-0.5 bg-primary" />}
            <div
              data-shell-header
              draggable={renaming !== n && placed.length > 1}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData(VIEW_MIME, `shell:${n}`);
                setDrag(n);
              }}
              onDragEnd={endDrag}
              className={cn(
                'group flex items-center gap-1 h-7 shrink-0 pl-3 pr-1 border-b border-border bg-card text-[12px]',
                placed.length > 1 && 'cursor-grab',
                active ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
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
              {/* Pressing here focused this shell, which is the one that splits. */}
              <button type="button" aria-label={`Split ${name} right`} title={`New shell to the right  ${SPLIT_KEYS[0]}`} className={cn(ICON_BUTTON, 'w-5 h-5 ml-auto')} onClick={() => onAction({ type: 'newShell', edge: 'right' })}>
                <Columns2 size={11} />
              </button>
              <button type="button" aria-label={`Split ${name} down`} title={`New shell below  ${SPLIT_KEYS[1]}`} className={cn(ICON_BUTTON, 'w-5 h-5')} onClick={() => onAction({ type: 'newShell', edge: 'bottom' })}>
                <Rows2 size={11} />
              </button>
              <button
                type="button"
                aria-label={`Close ${name}`}
                title={n === 0 ? 'Close the session' : 'End this shell'}
                className={cn(ICON_BUTTON, 'w-5 h-5')}
                onClick={() => onClose(n)}
              >
                <X size={12} />
              </button>
            </div>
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
      {seams.map((s) => {
        const w = s.within;
        return (
          <Seam
            key={s.path}
            orientation={s.dir === 'row' ? 'vertical' : 'horizontal'}
            dragging={resizing && seam?.path === s.path}
            onStart={() => { setSeam(s); startResize(); }}
            className="absolute"
            style={s.dir === 'row'
              ? { left: `${(w.left + w.width * s.frac) * 100}%`, top: `${w.top * 100}%`, height: `${w.height * 100}%` }
              : { top: `${(w.top + w.height * s.frac) * 100}%`, left: `${w.left * 100}%`, width: `${w.width * 100}%` }}
          />
        );
      })}
      {landing && <DropPreview rect={landing} />}
      {resizing && <div className={cn('fixed inset-0 z-50', seam?.dir === 'row' ? 'cursor-col-resize' : 'cursor-row-resize')} />}
    </div>
  );
}
