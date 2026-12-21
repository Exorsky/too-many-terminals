import { useEffect, useRef, useState } from 'react';
import { shellPtyId } from '@/lib/sessions';
import { useDragValue } from '@/lib/use-drag-value';
import type { SessionTool, Tab } from '@/types';
import FileExplorerPanel from './FileExplorerPanel';
import FileViewer from './FileViewer';
import Seam from './Seam';
import Terminal from './Terminal';

export interface SessionWorkspaceProps {
  session: Tab;
  tool: SessionTool;
  /** Which of the session's split shells this is (1, 2, …); absent for the
   *  session's own terminal. */
  shellN?: number;
  /** The session is on screen and should hold a live pty. False while an
   *  overlay (Settings, the archive browser, To-Do) covers it. */
  active: boolean;
  /** This pane has the keyboard. With four terminals on screen, knowing which
   *  one takes your next keystroke matters more than anything else the chrome
   *  could say — so an unfocused pane dims and gives up the accent rule. */
  paneFocused?: boolean;
  onInterrupt: () => void;
  /** Spawns this session's shell pty on first use of the Shell tool. */
  onNeedShell: () => void;
}

/** Claude / Shell / Files, and nothing else. These are the session's *tools*,
 *  not a list of sessions — the distinction the whole layout turns on. A shell
 *  session has no Claude tool; there's no process to show.
 *
 *  A pane shows exactly one of them. There is no strip to switch between them
 *  in place: switching in place and arranging on the grid were two answers to
 *  the same question, and the grid is the one you can lay out. */
function toolsFor(session: Tab): SessionTool[] {
  return session.kind === 'claude' ? ['claude', 'shell', 'files'] : ['shell', 'files'];
}

/** One of a session's tools, filling a pane.
 *
 *  Deliberately chrome-less: no header, no strip of its own. The pane's tab
 *  says which session and which tool this is, and the pane's controls sit at
 *  the strip's trailing edge — so a four-pane grid spends one 32px row per
 *  pane on chrome instead of three.
 *  See docs/features/session-workspace.md. */
export default function SessionWorkspace({
  session, tool, shellN, active, paneFocused = true, onInterrupt, onNeedShell,
}: SessionWorkspaceProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  /** The file the Files tool currently has open, as a synthetic file tab —
   *  `FileViewer` wants a `Tab`, and this is the one place a file is ever one.
   *  Local to the workspace on purpose: an open file is a view of a session,
   *  not a session, so it neither persists nor appears anywhere in the list. */
  const [openFile, setOpenFile] = useState<Tab | null>(null);
  const [filesTreeWidth, setFilesTreeWidth] = useState(240);
  /** Which shell pty we've already asked for. Keyed by pty id, not a bare
   *  boolean, so a reused component still asks for each new shell once. */
  const shellStarted = useRef<string | null>(null);

  const tools = toolsFor(session);
  // A shell session has no Claude tool; landing on one would show an empty box.
  const current = tools.includes(tool) ? tool : tools[0];

  const onClaude = current === 'claude';

  // A shell session's own pane *is* its pty; only a derived shell needs one.
  const shellId = session.kind === 'shell' && !shellN ? session.id : shellPtyId(session.id, shellN);
  useEffect(() => {
    if (current !== 'shell' || shellId === session.id || shellStarted.current === shellId) return;
    shellStarted.current = shellId;
    onNeedShell();
  }, [current, shellId, session.id, onNeedShell]);

  const [draggingTree, startTreeSeam] = useDragValue(
    (e) => {
      const row = rowRef.current;
      if (!row) return null;
      return e.clientX - row.getBoundingClientRect().left;
    },
    (w) => setFilesTreeWidth(Math.min(460, Math.max(180, w))),
  );

  // A file left open in the Files tool belongs to the session it was opened
  // from; switching sessions must not carry it across.
  useEffect(() => { setOpenFile(null); }, [session.id]);

  // A pane only takes keystrokes when it has focus; without this every pane
  // calls `term.focus()` on attach and the last one to render steals them.
  const live = active && paneFocused;

  const openFileAt = (dir: string, path: string) => {
    setOpenFile({
      id: `${session.id}::file`,
      kind: 'file',
      name: path.split(/[/\\]/).pop() || path,
      shellId: null,
      cwd: dir,
      projectDir: session.projectDir,
      resumeSessionId: null,
      exited: false,
      status: 'new',
      path,
    });
  };

  return (
    <div className="relative flex flex-col flex-1 min-w-0 min-h-0 bg-background">
      {/* One pane renders ONE tool. It used to render all three and hide two,
          which was cheaper on tool switches but made "Claude here, its shell
          next door" impossible: both panes would mount a <Terminal> for the
          same pty and one of them would paint nothing. The buffer survives the
          switch anyway — an xterm instance lives in `terminalCache`, outside
          React, and is re-attached on the way back. */}
      <div ref={rowRef} className="relative flex-1 min-h-0">
        {onClaude && session.kind === 'claude' && (
          <div className="absolute inset-0">
            <Terminal
              tabId={session.id}
              isVisible={active}
              focused={live}
              onInterrupt={onInterrupt}
              cwd={session.cwd}
            />
          </div>
        )}

        {/* Shell — a second pty in the same directory. Spawned on first visit,
            then kept, so switching back lands on the same scrollback. */}
        {current === 'shell' && (
        <div className="absolute inset-0">
          {/* A shell-kind session *is* its shell; a Claude session gets a
              derived one. Either way, one terminal. */}
          <Terminal
            tabId={shellId}
            isVisible={active}
            focused={live}
            cwd={session.cwd}
          />
        </div>
        )}

        {/* Files — the session's own directory, tree beside editor. Scoped to
            this session's cwd, not to every open project: the explorer is part
            of the session now, not a panel docked to the window. */}
        {current === 'files' && (
        <div className="absolute inset-0 flex">
          <div style={{ width: filesTreeWidth }} className="shrink-0 min-w-0 border-r border-border">
            <FileExplorerPanel
              projects={[session.cwd]}
              activePath={openFile?.path ?? null}
              onOpenFile={openFileAt}
            />
          </div>
          <Seam
            orientation="vertical"
            dragging={draggingTree}
            onStart={startTreeSeam}
            className="relative shrink-0"
          />
          <div className="relative flex-1 min-w-0">
            {openFile ? (
              <FileViewer
                key={openFile.path}
                tab={openFile}
                isVisible={active}
                onDirtyChange={() => {}}
                onOpenFile={openFileAt}
              />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-[12px] text-muted-foreground">
                Pick a file to read or edit.
              </div>
            )}
          </div>
          {draggingTree && <div className="fixed inset-0 z-50 cursor-col-resize" />}
        </div>
        )}
      </div>
    </div>
  );
}
