import { agentLabel } from '@/lib/agents';
import { STATE_DOT } from '@/lib/sessions';
import { cn } from '@/lib/utils';
import type { Tab } from '@/types';

/** Along the bottom while Claude is off screen and waits on you: what it asks,
 *  and the way back. It only leads there. A permission prompt is answered in
 *  Claude's own terminal, where you can read all of it. */
export default function ClaudeBar({ session, onGo }: { session: Tab; onGo: () => void }) {
  const name = agentLabel(session);
  return (
    <div role="status" data-claude-bar className="flex items-center gap-2.5 h-10 shrink-0 px-3.5 border-t border-border bg-card text-[12px]">
      <span className={cn('w-[7px] h-[7px] shrink-0 rounded-full', STATE_DOT.attention)} />
      <span className="shrink-0 font-semibold text-foreground">{name} asks:</span>
      <span className="truncate min-w-0 font-mono text-[11.5px] text-dim" title={session.statusDetail}>{session.statusDetail ?? 'it needs your input'}</span>
      <button
        type="button"
        onClick={onGo}
        className="ml-auto shrink-0 h-7 px-3 rounded-sm border border-border bg-raised text-foreground text-[12px] cursor-pointer font-inherit hover:border-border-hover"
      >
        Go to {name}
      </button>
    </div>
  );
}
