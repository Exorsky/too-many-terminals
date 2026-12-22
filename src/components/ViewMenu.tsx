import { useRef } from 'react';
import { EyeOff, PanelBottom, PanelRight } from 'lucide-react';
import { isShown, onScreen, type Drop, type SessionView, type ViewAction, type ViewTab } from '@/lib/session-view';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu';

/** Right-click on a view's tab or header: what dragging it does, for whoever
 *  hasn't found out it can be dragged, or can't. */
export default function ViewMenu({ tab, view, canPlace, onAction, children }: {
  tab: ViewTab;
  view: SessionView;
  /** It fits there. */
  canPlace: (tab: ViewTab, drop: Drop) => boolean;
  onAction: (action: ViewAction) => void;
  children: React.ReactNode;
}) {
  const chose = useRef(false);
  return (
    <ContextMenu onOpenChange={(open) => { if (open) chose.current = false; }}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      {/* The focus goes where the action puts it; with none chosen, back where it was. */}
      <ContextMenuContent onCloseAutoFocus={(e) => { if (chose.current) e.preventDefault(); }}>
        <Items tab={tab} view={view} canPlace={canPlace} onAction={(a) => { chose.current = true; onAction(a); }} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Its own component so what fits is worked out when the menu opens. */
function Items({ tab, view, canPlace, onAction }: Omit<Parameters<typeof ViewMenu>[0], 'children'>) {
  const right: Drop = { at: null, edge: 'right' };
  const below: Drop = { at: null, edge: 'bottom' };
  const alone = onScreen(view).length === 1;
  return (
    <>
      <ContextMenuItem disabled={!canPlace(tab, right)} onSelect={() => onAction({ type: 'place', tab, drop: right })}>
        <PanelRight size={13} /><span>Open right</span>
      </ContextMenuItem>
      <ContextMenuItem disabled={!canPlace(tab, below)} onSelect={() => onAction({ type: 'place', tab, drop: below })}>
        <PanelBottom size={13} /><span>Open below</span>
      </ContextMenuItem>
      <ContextMenuItem disabled={!isShown(view, tab) || (alone && tab === view.primary)} onSelect={() => onAction({ type: 'hide', tab })}>
        <EyeOff size={13} /><span>Take off screen</span>
      </ContextMenuItem>
    </>
  );
}
