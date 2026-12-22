import { useState } from 'react';
import {
  Archive, Code, EyeOff, Folder, FolderInput, FolderOpen, Inbox, Moon, Pencil, Pin, PinOff, Plus, Upload, X,
} from 'lucide-react';
import * as ipc from '@/lib/ipc';
import { folderName } from '@/lib/utils';
import type { Tab } from '@/types';
import SessionEditDialog from './SessionEditDialog';
import { notice } from './Notice';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** Everything a session can have done to it, keyed by its id. App builds this
 *  once; the sidebar row, the title bar and the inspector all hand it to the same
 *  menu, so the three can't drift apart again. */
export interface SessionActions {
  rename: (tabId: string, name: string) => void;
  setProject: (tabId: string, projectDir: string | null) => void;
  togglePin: (tabId: string) => void;
  createTask: (tabId: string) => void;
  /** Take the session off the screen, back to the one before. It keeps running. */
  hide: (tabId: string) => void;
  openDirectory: (dir: string) => void;
  openInVscode: (tabId: string) => void;
  /** Free its process now rather than after the auto-sleep wait. */
  sleep: (tabId: string) => void;
  archive: (tabId: string, archived: boolean) => void;
  close: (tabId: string) => void;
}

/** The one session menu. `children` is its trigger — a ⋯ on a row, a ▾ on a
 *  tab, a hidden anchor for right-click — and `open`/`onOpenChange` let the
 *  owner open it from a context-menu event as well. */
/** Export with a word on screen: busy while the file is written, then where
 *  it went, or why it didn't. */
export async function exportWithNotice(projectDir: string, sessionId: string) {
  try {
    const dest = await ipc.exportSession(projectDir, sessionId, () => notice.busy('Exporting the session…'));
    if (dest) notice.done(`Exported to ${dest.split(/[\\/]/).pop()}`);
  } catch (e) {
    notice.error(`Couldn't export: ${String(e)}`);
  }
}

export default function SessionMenu({
  tab, projects, actions, current = false, open, onOpenChange, editing: editingProp, onEditingChange, align = 'end', children,
}: {
  tab: Tab;
  projects: string[];
  actions: SessionActions;
  /** The session on screen: it can be taken off it, but not put to sleep. */
  current?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The Edit dialog, for an owner that opens it another way (a double-click). */
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  align?: 'start' | 'end';
  children: React.ReactNode;
}) {
  const [ownEditing, setOwnEditing] = useState(false);
  const editing = editingProp ?? ownEditing;
  const setEditing = onEditingChange ?? setOwnEditing;
  const id = tab.id;
  return (
    <>
      {/* Outside the trigger's element: a portal still bubbles React events
          to its parent, and clicks in the dialog mustn't select the row. */}
      {editing && (
        <SessionEditDialog
          tab={tab}
          projects={projects}
          onClose={() => setEditing(false)}
          onSave={(e) => {
            if (e.name !== tab.name) actions.rename(id, e.name);
            if (e.projectDir !== tab.projectDir) actions.setProject(id, e.projectDir);
            if (e.pinned !== !!tab.pinned) actions.togglePin(id);
          }}
        />
      )}
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="min-w-48" onClick={(e) => e.stopPropagation()}>
          <DropdownMenuItem onSelect={() => setEditing(true)}><Pencil size={13} /><span>Edit…</span></DropdownMenuItem>
          <DropdownMenuItem onSelect={() => actions.togglePin(id)}>
            {tab.pinned ? <PinOff size={13} /> : <Pin size={13} />}
            <span>{tab.pinned ? 'Unpin' : 'Pin'}</span>
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><FolderInput size={13} /><span>Move to project…</span></DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-[60vh] overflow-y-auto">
              {projects.map((dir) => (
                <DropdownMenuItem key={dir} onSelect={() => actions.setProject(id, dir)} disabled={tab.projectDir === dir}>
                  <Folder size={13} /><span>{folderName(dir)}</span>
                </DropdownMenuItem>
              ))}
              {projects.length > 0 && <DropdownMenuSeparator />}
              <DropdownMenuItem onSelect={() => actions.setProject(id, null)} disabled={tab.projectDir === null}>
                <Inbox size={13} /><span>Inbox</span>
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onSelect={() => actions.createTask(id)}><Plus size={13} /><span>Create To-Do…</span></DropdownMenuItem>
          <DropdownMenuSeparator />
          {current && (
            <DropdownMenuItem onSelect={() => actions.hide(id)}><EyeOff size={13} /><span>Take off screen</span></DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => actions.openDirectory(tab.cwd)}><FolderOpen size={13} /><span>Open directory</span></DropdownMenuItem>
          {tab.kind === 'claude' && tab.resumeSessionId && (
            <>
              <DropdownMenuItem onSelect={() => actions.openInVscode(id)}><Code size={13} /><span>Open in VS Code</span></DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { void exportWithNotice(tab.cwd, tab.resumeSessionId!); }}>
                <Upload size={13} /><span>Export session…</span>
              </DropdownMenuItem>
              {/* Not for the session on screen: being shown wakes it again. */}
              {!current && !tab.dormant && !tab.exited && (
                <DropdownMenuItem onSelect={() => actions.sleep(id)}>
                  <Moon size={13} /><span>Sleep</span>
                </DropdownMenuItem>
              )}
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => actions.archive(id, !tab.archived)}>
            <Archive size={13} /><span>{tab.archived ? 'Unarchive' : 'Archive'}</span>
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => actions.close(id)}>
            <X size={13} /><span>Close session</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
