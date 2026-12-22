import { useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { confirmAction } from '@/lib/confirm';
import { draftOf, dropDraft } from '@/lib/drafts';
import type { OpenDiff, OpenFile, SessionView } from '@/lib/session-view';
import { useDragValue } from '@/lib/use-drag-value';
import { cn, ICON_BUTTON } from '@/lib/utils';
import type { Tab } from '@/types';
import ChangesPanel from './ChangesPanel';
import DiffView from './DiffView';
import FileExplorerPanel from './FileExplorerPanel';
import PaneFile from './PaneFile';
import Seam from './Seam';

/** A list and what you picked from it: side by side when there is room, the
 *  list above when the tab is narrow. With nothing picked the list has it all. */
function ListAndReader({ list, reader }: { list: React.ReactNode; reader: React.ReactNode | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(280);
  const [dragging, start] = useDragValue(
    (e) => (box.current ? e.clientX - box.current.getBoundingClientRect().left : null),
    (w) => setWidth(Math.min(520, Math.max(200, w))),
  );
  return (
    <div className="@container absolute inset-0">
      <div ref={box} className="flex flex-col @min-[640px]:flex-row w-full h-full">
        <div
          style={{ '--list': `${width}px` } as React.CSSProperties}
          className={cn('min-w-0 min-h-0', reader
            ? 'w-full h-2/5 shrink-0 border-b border-border @min-[640px]:w-(--list) @min-[640px]:h-full @min-[640px]:border-b-0'
            : 'flex-1')}
        >
          {list}
        </div>
        {reader && (
          <>
            <Seam orientation="vertical" dragging={dragging} onStart={start} className="relative shrink-0 hidden @min-[640px]:block" />
            <div className="relative flex flex-col flex-1 min-w-0 min-h-0">{reader}</div>
          </>
        )}
      </div>
      {dragging && <div className="fixed inset-0 z-50 cursor-col-resize" />}
    </div>
  );
}

/** Open files, one on screen. The others stay mounted: an unsaved edit must
 *  survive a look at another file. */
export function OpenFiles({ files, active, visible, onPick, onClose, onOpenFile }: {
  files: OpenFile[];
  active: string | null;
  visible: boolean;
  onPick: (file: OpenFile) => void;
  onClose: (path: string) => void;
  onOpenFile: (dir: string, path: string) => void;
}) {
  const close = async (path: string, name: string) => {
    if (draftOf(path) && !await confirmAction({
      title: `Close ${name}?`, body: 'It has unsaved changes. Closing it discards them.', confirmLabel: 'Discard changes',
    })) return;
    dropDraft(path);
    onClose(path);
  };
  return (
    <>
      <div className="flex items-stretch h-7 shrink-0 border-b border-border bg-card overflow-x-auto scrollbar-thin">
        {files.map((f) => {
          const name = f.path.split(/[/\\]/).pop() || f.path;
          const on = f.path === active;
          return (
            <div
              key={f.path}
              data-open-file
              data-active={on || undefined}
              title={f.path}
              className={cn(
                'flex items-center gap-1 shrink-0 pl-2.5 pr-1 max-w-[220px] border-r border-border text-[12px]',
                on ? 'bg-background text-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-hover',
              )}
              onAuxClick={(e) => { if (e.button === 1) void close(f.path, name); }}
            >
              <button type="button" className="truncate border-none bg-transparent p-0 text-inherit font-inherit cursor-pointer" onClick={() => onPick(f)}>{name}</button>
              <button type="button" aria-label={`Close ${name}`} className={cn(ICON_BUTTON, 'w-4 h-4')} onClick={() => { void close(f.path, name); }}><X size={11} /></button>
            </div>
          );
        })}
      </div>
      <div className="relative flex-1 min-h-0">
        {files.map((f) => (
          <div key={f.path} className={cn('absolute inset-0 flex', f.path !== active && 'hidden')}>
            <PaneFile content={f} active={visible && f.path === active} onOpenFile={onOpenFile} />
          </div>
        ))}
      </div>
    </>
  );
}

/** The Files tab: the session's folder, and the files open from it. */
export function SessionFiles({ session, files, visible, onOpenFile, onClose }: {
  session: Tab;
  files: SessionView['files'];
  visible: boolean;
  onOpenFile: (dir: string, path: string) => void;
  onClose: (path: string) => void;
}) {
  // The same array each time: a new one starts Find files over.
  const folders = useMemo(() => [session.cwd], [session.cwd]);
  return (
    <ListAndReader
      list={<FileExplorerPanel projects={folders} visible={visible} activePath={files.active} onOpenFile={onOpenFile} />}
      reader={files.open.length === 0 ? null : (
        <OpenFiles files={files.open} active={files.active} visible={visible} onPick={(f) => onOpenFile(f.dir, f.path)} onClose={onClose} onOpenFile={onOpenFile} />
      )}
    />
  );
}

/** The Changes tab: what changed, and one file's diff. */
export function SessionChanges({ session, diff, onOpenDiff, onCloseDiff, onOpenFile }: {
  session: Tab;
  diff: OpenDiff | null;
  onOpenDiff: (diff: OpenDiff) => void;
  onCloseDiff: () => void;
  onOpenFile: (dir: string, path: string) => void;
}) {
  return (
    <ListAndReader
      list={<ChangesPanel session={session} onOpenDiff={(dir, path, commit) => onOpenDiff({ dir, path, commit })} />}
      reader={diff && <DiffView key={`${diff.commit}:${diff.path}`} {...diff} onOpenFile={onOpenFile} onClose={onCloseDiff} />}
    />
  );
}
