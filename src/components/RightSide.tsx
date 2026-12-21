import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FileText, FolderTree, GitCompare, Info, ScrollText } from 'lucide-react';
import { ICON_ONLY_BELOW, RIGHT_TAB_LABEL, RIGHT_TABS, type RightTab } from '@/lib/right-side';
import { transcriptToMarkdown } from '@/lib/transcript';
import { useTranscript } from '@/lib/use-transcript';
import { cn, hasSelectionIn } from '@/lib/utils';
import type { Tab } from '@/types';
import MarkdownPane from './MarkdownPane';
import type { MarkdownView } from './SessionControls';

const ICON: Record<RightTab, typeof FileText> = {
  transcript: FileText, changes: GitCompare, files: FolderTree, recap: ScrollText, details: Info,
};

/** How often an on-screen transcript re-reads while its session is live, so
 *  new turns show up as Claude answers. */
const LIVE_FOLLOW_MS = 1200;

/** The session's views as tabs over one view: Transcript · Changes · Files ·
 *  Recap · Details. One at a time, never a ×: these views always live here,
 *  and the header toggle (⌘J) is what puts the whole side away.
 *
 *  The views are built by the caller and stay mounted while the side is up,
 *  so the file tree keeps what you expanded when you look at Changes and back.
 *  See docs/features/session-workspace.md#the-right-side. */
export default function RightSide({ tab, width, views, badges, onSelect }: {
  tab: RightTab;
  width: number;
  views: Record<RightTab, ReactNode>;
  /** A count or a dot beside a tab's label: files changed, an unread recap. */
  badges?: Partial<Record<RightTab, ReactNode>>;
  onSelect: (tab: RightTab) => void;
}) {
  // Six labels don't fit at 280px: inactive tabs keep only their icon.
  const iconOnly = width < ICON_ONLY_BELOW;
  return (
    <div data-right-side className="flex flex-col w-full h-full min-w-0 min-h-0 bg-card">
      <div role="tablist" aria-label="Right side views" className="flex items-stretch h-7 shrink-0 px-1 gap-0.5 border-b border-border">
        {RIGHT_TABS.map((t) => {
          const Icon = ICON[t];
          const active = t === tab;
          const label = !iconOnly || active;
          return (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={RIGHT_TAB_LABEL[t]}
              title={RIGHT_TAB_LABEL[t]}
              onClick={() => onSelect(t)}
              className={cn(
                'flex items-center gap-1.5 min-w-0 my-0.5 px-2 rounded-sm border-none cursor-pointer font-inherit text-[11.5px] transition-colors',
                // Raised, not orange: the one accent on screen is the focused
                // terminal's, and a tab strip isn't what you work in.
                active ? 'bg-raised text-foreground' : 'bg-transparent text-muted-foreground hover:text-foreground hover:bg-hover',
                !label && 'px-1.5',
              )}
            >
              <Icon size={12} className={cn('shrink-0', t === 'transcript' && active && 'text-cyan')} />
              {label && <span className="truncate">{RIGHT_TAB_LABEL[t]}</span>}
              {badges?.[t]}
            </button>
          );
        })}
      </div>
      <div className="relative flex-1 min-h-0">
        {RIGHT_TABS.map((t) => (
          <div key={t} role="tabpanel" aria-label={RIGHT_TAB_LABEL[t]} hidden={t !== tab} className="absolute inset-0 flex flex-col min-h-0">
            {views[t]}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The collapsed right side: an 8px strip at the window edge.
 *
 *  Visible, not a bare hot zone — an invisible edge doesn't announce itself,
 *  and when the window isn't flush against the screen the pointer misses it.
 *  Hover waits 300ms (the edge is on the way to a scrollbar or a window
 *  button, so crossing it isn't a request); a click or focus doesn't. Dragging it
 *  leftwards pulls the side back open at that width. */
export function RightEdge({ onPeek, hover, onDragStart }: {
  onPeek: () => void;
  /** Settings › Interface: hovering shows the side; off, only a click does. */
  hover: boolean;
  onDragStart: () => void;
}) {
  const timer = useRef<number | null>(null);
  const cancel = () => {
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
  };
  useEffect(() => cancel, []);

  return (
    <button
      type="button"
      data-right-edge
      aria-label="Show the right side"
      title="Right side"
      className="group flex items-center justify-center w-2 shrink-0 border-l border-border bg-card cursor-pointer p-0"
      onMouseEnter={() => { cancel(); if (hover) timer.current = window.setTimeout(onPeek, 300); }}
      onMouseLeave={cancel}
      onMouseDown={(e) => { if (e.button === 0) onDragStart(); }}
      onClick={() => { cancel(); onPeek(); }}
      onFocus={onPeek}
    >
      <span className={cn(
        'w-0.5 h-6 rounded-full bg-border transition-[height,background-color] duration-100',
        'group-hover:h-11 group-hover:bg-muted-foreground',
      )} />
    </button>
  );
}

/** The session's transcript, read as Markdown, following the session live
 *  while it's on screen. */
export function TranscriptView({ session, visible, view, onSetView, goTo, onWent }: {
  session: Tab;
  /** On screen: only then is it read, and re-read on a tick. */
  visible: boolean;
  view: MarkdownView;
  onSetView: (view: MarkdownView) => void;
  goTo?: { turn: number };
  onWent?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [reload, setReload] = useState(0);
  const readable = session.kind === 'claude' && !!session.resumeSessionId;
  const reading = readable && visible;
  const { turns, error } = useTranscript(reading ? session.cwd : null, reading ? session.resumeSessionId : null, reload);
  const markdown = useMemo(() => (turns ? transcriptToMarkdown(turns) : ''), [turns]);

  // Live-follow: re-read on a steady tick so new turns appear as Claude
  // answers — including plain-text replies, which never flip it to `working`.
  useEffect(() => {
    if (!reading || session.exited) return;
    const timer = setInterval(() => {
      // Never re-read out from under someone who is selecting text: WebKit
      // drops the selection the moment the nodes under it are replaced.
      if (hasSelectionIn(rootRef.current)) return;
      setReload((k) => k + 1);
    }, LIVE_FOLLOW_MS);
    return () => clearInterval(timer);
  }, [reading, session.id, session.exited]);

  if (!readable) {
    return (
      <div className="px-3 py-6 text-center text-[12px] text-muted-foreground">
        {session.kind === 'claude' ? 'No transcript yet: it starts with the first message.' : 'A shell has no transcript.'}
      </div>
    );
  }
  return (
    <div ref={rootRef} className="flex flex-col flex-1 min-h-0">
      <MarkdownPane
        turns={turns}
        error={error}
        view={view}
        onSetView={onSetView}
        onRefresh={() => setReload((k) => k + 1)}
        turnsCount={turns ? turns.length : null}
        markdownText={markdown}
        fill
        cwd={session.cwd}
        goTo={goTo}
        onWent={onWent}
        className="flex-1"
      />
    </div>
  );
}
