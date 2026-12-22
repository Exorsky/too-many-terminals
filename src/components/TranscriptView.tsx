import { useEffect, useMemo, useRef, useState } from 'react';
import { transcriptToMarkdown } from '@/lib/transcript';
import { useTranscript } from '@/lib/use-transcript';
import { hasSelectionIn } from '@/lib/utils';
import type { Tab } from '@/types';
import MarkdownPane from './MarkdownPane';

/** How often an on-screen transcript re-reads while its session is live, so
 *  new turns show up as Claude answers. */
const LIVE_FOLLOW_MS = 1200;

/** The session's transcript, read as Markdown, following the session live
 *  while it's on screen. */
export default function TranscriptView({ session, visible, goTo, onWent }: {
  session: Tab;
  /** On screen: only then is it re-read on a tick. */
  visible: boolean;
  goTo?: { turn: number };
  onWent?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [reload, setReload] = useState(0);
  const readable = session.kind === 'claude' && !!session.resumeSessionId;
  const reading = readable && visible;
  const { turns, error } = useTranscript(readable ? session.cwd : null, readable ? session.resumeSessionId : null, reload);

  // Off screen it keeps what it had, and your place in it; back, it catches up.
  const wasReading = useRef(reading);
  useEffect(() => {
    if (reading && !wasReading.current) setReload((k) => k + 1);
    wasReading.current = reading;
  }, [reading]);
  const markdown = useMemo(() => (turns ? transcriptToMarkdown(turns) : ''), [turns]);

  // Live-follow: re-read on a steady tick so new turns appear as Claude
  // answers — including plain-text replies, which never flip it to `working`.
  useEffect(() => {
    if (!reading || session.exited) return;
    const timer = setInterval(() => {
      // Never re-read out from under someone who is selecting text: WebKit
      // drops the selection the moment the nodes under it are replaced.
      if (document.hidden || hasSelectionIn(rootRef.current)) return;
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
        markdownText={markdown}
        visible={visible}
        fill
        cwd={session.cwd}
        goTo={goTo}
        onWent={onWent}
        className="flex-1"
      />
    </div>
  );
}
