import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { sessionState, STATE_DOT, STATE_LABEL } from '@/lib/sessions';
import { cn, ICON_BUTTON } from '@/lib/utils';
import type { Tab } from '@/types';
import AgentTag from './AgentTag';
import IssueChip, { useIssueName } from './IssueChip';
import SessionMenu, { type SessionActions } from './SessionMenu';

/** The session you are in: its dot, name, ticket and menu (▾, or a
 *  right-click). In the title bar; in focus mode, at the start of the strip. */
export default function SessionTitle({ session, projects, actions, className }: {
  session: Tab;
  projects: string[];
  actions: SessionActions;
  className?: string;
}) {
  const [menu, setMenu] = useState(false);
  const { key, label } = useIssueName(session.name);
  return (
    <div
      data-session-title
      title={session.cwd}
      className={cn('flex items-center gap-2 min-w-0', className)}
      onContextMenu={(e) => { e.preventDefault(); setMenu(true); }}
    >
      <span role="img" aria-label={STATE_LABEL[sessionState(session)]} className={cn('w-2 h-2 shrink-0 rounded-full box-border', STATE_DOT[sessionState(session)])} />
      {session.agent === 'qwen' && <AgentTag agent="qwen" />}
      <span data-session-title-name className="truncate min-w-0 text-[13px] font-semibold text-foreground">{label}</span>
      {key && <IssueChip text={key} size="xs" />}
      <SessionMenu tab={session} projects={projects} actions={actions} current open={menu} onOpenChange={setMenu} align="start">
        <button
          type="button"
          aria-label={`Session menu for ${session.name}`}
          title="Session menu"
          className={cn(ICON_BUTTON, 'w-5 h-5 data-[state=open]:bg-selected')}
        >
          <ChevronDown size={12} />
        </button>
      </SessionMenu>
    </div>
  );
}
