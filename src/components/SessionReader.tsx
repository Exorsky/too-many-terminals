import { useEffect, useMemo, useRef } from 'react';
import { ArrowRight, FileText, X } from 'lucide-react';
import type { SessionHistoryEntry } from '@/types';
import { transcriptToMarkdown } from '@/lib/transcript';
import { useTranscript } from '@/lib/use-transcript';
import CopyButton from './CopyButton';
import FindBar from './FindBar';
import TranscriptDocument from './TranscriptDocument';
import TranscriptStates from './TranscriptStates';

interface SessionReaderProps {
  projectDir: string;
  entry: SessionHistoryEntry;
  onClose: () => void;
  onResume: (projectDir: string, entry: SessionHistoryEntry) => void;
}

function folderName(dir: string): string {
  return dir.split(/[/\\]/).filter(Boolean).pop() ?? dir;
}

/** Full-pane reader opened from Session History — its own toolbar (title, meta,
 *  copy, resume, close) over the shared transcript document.
 *  The in-place tab reader lives in `MarkdownPane` instead. */
export default function SessionReader({ projectDir, entry, onClose, onResume }: SessionReaderProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const { turns, error } = useTranscript(projectDir, entry.sessionId, 0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const fullMarkdown = useMemo(() => (turns ? transcriptToMarkdown(turns) : ''), [turns]);

  return (
    <div className="relative flex flex-col h-full overflow-hidden bg-background">
      <FindBar scrollRef={scrollRef} />
      <div className="flex items-center gap-3 h-11 px-4 border-b border-border shrink-0 bg-gradient-to-b from-card to-background">
        <FileText size={14} className="text-cyan shrink-0" />
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-foreground truncate">{entry.preview || 'Session'}</div>
          <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            <span className="truncate">{folderName(projectDir)}</span>
            <span className="opacity-50">·</span>
            <span className="shrink-0 px-1 rounded-sm border border-border bg-hover" title={entry.sessionId}>
              {entry.sessionId.slice(0, 7)}
            </span>
            {turns && (
              <>
                <span className="opacity-50">·</span>
                <span className="shrink-0 font-mono tabular-nums">{turns.length} turns</span>
              </>
            )}
          </div>
        </div>

        <div className="flex-1" />

        <CopyButton text={fullMarkdown} label="Copy all" />
        <button
          onClick={() => onResume(projectDir, entry)}
          className="inline-flex items-center gap-1.5 text-[13px] rounded-md border border-primary/35 bg-primary/[0.08] text-primary px-2.5 py-1 cursor-pointer font-inherit hover:bg-primary/[0.14] transition-colors"
        >
          <ArrowRight size={12} /> Resume
        </button>
        <button
          onClick={onClose}
          title="Close reader (Esc)"
          className="flex items-center justify-center w-6 h-6 rounded-md text-muted-foreground hover:text-foreground hover:bg-selected cursor-pointer bg-transparent border-none"
        >
          <X size={14} />
        </button>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto scrollbar-thin">
        <TranscriptStates turns={turns} error={error} />
        {turns && turns.length > 0 && <TranscriptDocument turns={turns} cwd={projectDir} />}
      </div>
    </div>
  );
}
