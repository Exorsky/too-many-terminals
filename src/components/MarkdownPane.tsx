import { useEffect, useLayoutEffect, useRef } from 'react';
import type { TranscriptTurn } from '@/types';
import { cn } from '@/lib/utils';
import CopyButton from './CopyButton';
import FindBar from './FindBar';
import TranscriptDocument from './TranscriptDocument';
import TranscriptStates from './TranscriptStates';

interface MarkdownPaneProps {
  turns: TranscriptTurn[] | null;
  error: string | null;
  /** The whole conversation, for "Copy all". */
  markdownText: string;
  /** On screen: ⌘F is only its then. */
  visible?: boolean;
  /** Fill the pane width instead of a centered reading measure. */
  fill?: boolean;
  /** The session's directory, so paths in replies resolve and link. */
  cwd?: string;
  /** Show this turn instead of the end; `onWent` says it's been done, so the
   *  next time the pane opens at the end again. */
  goTo?: { turn: number };
  onWent?: () => void;
  className?: string;
}

/** A session's transcript, scrolling. No header of its own: the tab or the
 *  view's header already names it, it follows the session by itself, and
 *  "Copy all" shows in the corner on hover. Opens at the bottom, so the newest
 *  turns are what you land on, and stays there as it grows. */
export default function MarkdownPane({
  turns, error, markdownText, visible = true, fill = false, cwd, goTo, onWent, className,
}: MarkdownPaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // Whether to keep the view pinned to the bottom. Starts true (open at bottom);
  // flips off when the reader scrolls up and back on when they return to the
  // end — so live updates tail the newest turns without yanking you off a spot.
  const stickToBottom = useRef(true);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  // Runs before paint so the jump is invisible. Keyed on `turns`: fires on the
  // initial load, on every refresh and on coming back on screen (hidden, there
  // is no end to scroll to); re-pins to the end only when we're
  // already following it.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && turns && turns.length > 0 && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [turns, visible]);

  // After the pin to the end above, so it wins.
  useLayoutEffect(() => {
    if (!goTo || !turns?.length) return;
    const el = scrollRef.current?.querySelector(`[data-turn="${goTo.turn}"]`);
    if (el) {
      stickToBottom.current = false;
      el.scrollIntoView({ block: 'start' });
    }
    onWent?.();
    // Not on `onWent`: a new closure is no new ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTo, turns]);

  return (
    <div className={cn('group/pane relative flex flex-col min-w-0 min-h-0', className)}>
      {visible && <FindBar scrollRef={scrollRef} />}
      <div ref={scrollRef} data-testid="transcript-scroll" className="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
        <TranscriptStates turns={turns} error={error} />
        {turns && turns.length > 0 && <TranscriptDocument turns={turns} fill={fill} cwd={cwd} />}
      </div>
      {/* Bottom right: a turn's own Copy is at its top right. */}
      {turns && turns.length > 0 && (
        <CopyButton
          text={markdownText}
          label={`Copy all ${turns.length} turns`}
          iconOnly
          className="absolute right-4 bottom-3 opacity-0 group-hover/pane:opacity-100 focus-visible:opacity-100"
        />
      )}
    </div>
  );
}
