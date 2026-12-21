import { useEffect, useState } from 'react';
import { File, Search } from 'lucide-react';
import { FILE_MIME } from '@/lib/dnd';
import { cn, folderName } from '@/lib/utils';
import { searchFiles, type FileMatch } from '@/lib/file-search';
import FileTree, { RevealMenu } from './FileTree';

interface FileExplorerPanelProps {
  projects: string[];
  activePath: string | null;
  onOpenFile: (dir: string, path: string) => void;
}

/** The right side's Files tab: one lazily-loaded tree per folder (the
 *  session's own), plus a bounded filename search across them. */
export default function FileExplorerPanel({ projects, activePath, onOpenFile }: FileExplorerPanelProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FileMatch[] | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults(null); return; }
    let cancelled = false;
    searchFiles(projects, q).then((matches) => { if (!cancelled) setResults(matches); });
    return () => { cancelled = true; };
  }, [query, projects]);

  const searching = query.trim().length > 0;

  return (
    <div className="flex flex-col w-full h-full bg-card">
      <div className="flex items-center gap-1.5 mx-2 mt-1.5 mb-1 px-2 py-1 rounded-md border border-border bg-background shrink-0">
        <Search size={12} className="text-muted-foreground shrink-0" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find files"
          className="flex-1 min-w-0 bg-transparent border-none outline-none text-[12px] text-foreground placeholder:text-muted-foreground font-inherit"
        />
      </div>
      <div className="flex-1 overflow-y-auto overflow-x-hidden scrollbar-thin py-1">
        {searching ? (
          results === null ? (
            <div className="px-3 py-2 text-[12px] text-muted-foreground">Searching…</div>
          ) : results.length === 0 ? (
            <div className="px-3 py-2 text-[12px] text-muted-foreground">No files match &ldquo;{query.trim()}&rdquo;.</div>
          ) : (
            results.map((m) => (
              <RevealMenu key={m.path} path={m.path}>
              <button
                type="button"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData(FILE_MIME, JSON.stringify({ dir: m.root, path: m.path }));
                }}
                className={cn(
                  'flex items-center gap-1.5 w-[calc(100%-8px)] mx-1 my-0.5 px-2 py-1 rounded-sm text-left',
                  'text-[12px] text-muted-foreground hover:text-foreground hover:bg-hover border-none bg-transparent cursor-pointer font-inherit',
                  m.path === activePath && 'text-foreground bg-selected',
                )}
                onClick={() => onOpenFile(m.root, m.path)}
                title={m.path}
              >
                <File size={12} className="shrink-0" />
                <span className="truncate">{m.name}</span>
              </button>
              </RevealMenu>
            ))
          )
        ) : projects.length === 0 ? (
          <div className="px-3 py-6 text-center text-[12px] text-muted-foreground">No folders open</div>
        ) : (
          projects.map((dir) => (
            <FileTree
              key={dir}
              root={{ name: folderName(dir), path: dir, isDir: true }}
              activePath={activePath}
              onOpen={(path) => onOpenFile(dir, path)}
            />
          ))
        )}
      </div>
    </div>
  );
}
