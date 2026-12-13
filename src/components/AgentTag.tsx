import type { AgentId } from '@/types';
import { AGENT_LABEL, AGENT_LETTER } from '@/lib/agents';
import { cn } from '@/lib/utils';

/** Which agent a session runs: a letter in a 1px frame, in metadata grey.
 *  Shape, not colour, on purpose — the status dot beside it owns colour, so
 *  "what state" and "whose" never get mixed up. See docs/features/qwen.md. */
export default function AgentTag({ agent, className }: { agent: AgentId; className?: string }) {
  return (
    <span
      title={`${AGENT_LABEL[agent]} Code`}
      aria-label={AGENT_LABEL[agent]}
      className={cn(
        'inline-flex items-center justify-center shrink-0 w-[15px] h-[15px] rounded-[2px] border border-faint',
        'font-mono text-[9.5px] leading-none text-dim',
        className,
      )}
    >
      {AGENT_LETTER[agent]}
    </span>
  );
}
