import { useMemo } from 'react';
import type { OpenFile } from '@/lib/session-view';
import type { Tab } from '@/types';
import FileViewer from './FileViewer';

export interface PaneFileProps {
  content: OpenFile;
  /** On screen, and the file picked. */
  active: boolean;
  /** A link followed from the Markdown preview opens beside it. */
  onOpenFile: (dir: string, path: string) => void;
}

/** One open file, in the Files tab (or on Home, with no session open).
 *
 *  `FileViewer` takes a `Tab`, which is the one place in the app a file is
 *  still modelled as one; building it here keeps that shape from leaking. */
export default function PaneFile({ content, active, onOpenFile }: PaneFileProps) {
  const name = content.path.split(/[/\\]/).pop() || content.path;
  const tab = useMemo<Tab>(() => ({
    id: `file:${content.path}`,
    kind: 'file',
    name,
    shellId: null,
    cwd: content.dir,
    projectDir: null,
    resumeSessionId: null,
    exited: false,
    status: 'new',
    path: content.path,
  }), [content.dir, content.path, name]);

  return (
    <div className="relative flex flex-col flex-1 min-w-0 min-h-0 bg-background">
      <div className="relative flex-1 min-h-0">
        <FileViewer
          key={content.path}
          tab={tab}
          isVisible={active}
          onDirtyChange={() => {}}
          onOpenFile={onOpenFile}
        />
      </div>
    </div>
  );
}
