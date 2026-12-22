import { memo } from 'react';
import type { TranscriptTurn } from '@/types';
import { roleLabel, turnToMarkdown } from '@/lib/transcript';
import { cn } from '@/lib/utils';
import CopyButton from './CopyButton';
import Markdown from './Markdown';
import PathText from './PathText';

function turnTime(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** Renders parsed transcript turns as a reading column — the shared document
 *  body behind both the History overlay (`SessionReader`) and the in-place
 *  markdown view (`MarkdownPane`). Presentational: callers own loading, error,
 *  empty, and the surrounding chrome. */
/** Memoised on purpose. A live session re-reads its transcript on a timer, and
 *  most of those reads return identical content — `useTranscript` keeps the same
 *  `turns` reference when nothing changed, so this skips rebuilding the whole
 *  document (and, with it, throwing away any text the reader had selected). */
function TranscriptDocument({ turns, fill = false, cwd }: {
  turns: TranscriptTurn[];
  /** Fill the container width (split pane) instead of a centered reading
   *  measure. The pane already constrains width, so an extra cap just leaves
   *  the text floating in a narrow column with uneven side gaps. */
  fill?: boolean;
  /** Where relative paths in replies resolve from. */
  cwd?: string;
}) {
  return (
    <div className={cn('pt-4 pb-6', fill ? 'px-4' : 'max-w-[760px] mx-auto px-5')}>
      {turns.map((turn, i) => {
        const showRole = i === 0 || turns[i - 1].role !== turn.role;
        return (
          <div key={i} data-turn={turn.turn ?? undefined} className={cn('group/turn relative', i > 0 && (showRole ? 'mt-5' : 'mt-3'))}>
            {showRole && (
              <div className={cn('flex items-center gap-2 mb-1 text-[11px] font-semibold uppercase tracking-[0.06em]', turn.role === 'user' ? 'text-primary' : 'text-cyan')}>
                {roleLabel(turn.role)}
                {turn.timestamp && <span className="text-muted-foreground font-medium normal-case tracking-normal">{turnTime(turn.timestamp)}</span>}
              </div>
            )}

            {turn.role === 'assistant' && (
              <div className="absolute right-0 top-0 opacity-0 group-hover/turn:opacity-100 transition-opacity">
                <CopyButton text={turnToMarkdown(turn)} label="Copy" />
              </div>
            )}

            {turn.role === 'user' ? (
              <div className="rounded-r-md border border-border border-l-2 border-l-primary/50 bg-card px-3 py-2 font-mono text-[13px] text-foreground whitespace-pre-wrap">
                {turn.blocks.map((b) => (b.kind === 'text' ? b.text : '')).join('\n')}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {turn.blocks.map((b, j) =>
                  b.kind === 'text' ? (
                    <Markdown key={j} source={b.text} cwd={cwd} />
                  ) : (
                    <div key={j} className="flex items-start gap-2 self-start max-w-full text-[13px] rounded-md border border-border bg-card px-2.5 py-1.5">
                      <span className="text-warning shrink-0 font-semibold">{b.name}</span>
                      {b.detail && (
                        <pre className="m-0 min-w-0 font-mono text-[12px] leading-[1.5] text-foreground/90 whitespace-pre-wrap break-words"><PathText text={b.detail} cwd={cwd} /></pre>
                      )}
                    </div>
                  ),
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default memo(TranscriptDocument);
