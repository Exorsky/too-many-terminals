import { ChevronDown, Columns2, FileText, SquareTerminal } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export type MarkdownView = 'rendered' | 'raw';

const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

/** ⌘J on macOS. Elsewhere Ctrl+J is a line feed the terminal needs (Claude
 *  Code's newline in its input), so the toggle takes Ctrl+Shift+J — the same
 *  move ⌘D made to Ctrl+Shift+D. */
export const RIGHT_SIDE_KEY = IS_MAC ? '⌘J' : 'Ctrl+Shift+J';

interface SessionControlsProps {
  /** Show the Transcript button: a readable session, and the button is on in Settings. */
  canRead: boolean;
  /** The right side is up on its Transcript tab. */
  transcriptShown: boolean;
  onTranscript: () => void;
  /** Open a new shell in a pane beside the focused one. */
  onSplitShell: (edge: 'right' | 'bottom') => void;
  rightOpen: boolean;
  onToggleRight: () => void;
}

/** Labelled, not bare glyphs: four look-alike icons at the strip's end were
 *  the thing people couldn't read. */
const BUTTON = 'flex items-center gap-1.5 h-7 px-2 rounded-sm cursor-pointer border-none font-inherit text-[12px] transition-colors';

/** A panel outline with its right part filled while the right side is open,
 *  hollow while it is folded away. */
function RightSideIcon({ open }: { open: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M15 3v18" />
      {open && <rect x="15" y="3" width="6" height="18" fill="currentColor" stroke="none" />}
    </svg>
  );
}

/** The current session's view controls, at the end of the session tab strip:
 *  the Split menu (shells beside the terminal), Transcript (opens the right
 *  side on it), and the right side's own toggle, last.
 *  See docs/features/session-workspace.md. */
export default function SessionControls({
  canRead, transcriptShown, onTranscript, onSplitShell, rightOpen, onToggleRight,
}: SessionControlsProps) {
  const mod = IS_MAC ? '⌘' : 'Ctrl+';

  return (
    <div className="flex items-center gap-0.5 shrink-0">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Split"
            title={`Split  ${IS_MAC ? '⌘D' : 'Ctrl+Shift+D'}`}
            className={cn(BUTTON, 'bg-transparent text-muted-foreground hover:text-foreground hover:bg-selected')}
          >
            <Columns2 size={13} />
            <span>Split</span>
            <ChevronDown size={11} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={6} className="w-56">
          <DropdownMenuItem onClick={() => onSplitShell('right')}>
            <SquareTerminal size={13} />
            <span>Shell to the right</span>
            <span className="ml-auto font-mono text-[11px] text-muted-foreground">{IS_MAC ? '⌘D' : `${mod}Shift+D`}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onSplitShell('bottom')}>
            <SquareTerminal size={13} />
            <span>Shell below</span>
            <span className="ml-auto font-mono text-[11px] text-muted-foreground">{IS_MAC ? '⌘⇧D' : `${mod}Shift+Alt+D`}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {canRead && (
        <button
          type="button"
          onClick={onTranscript}
          title="Read the session as Markdown, on the right side"
          aria-pressed={transcriptShown}
          className={cn(
            BUTTON,
            transcriptShown
              ? 'bg-secondary text-cyan'
              : 'bg-transparent text-muted-foreground hover:text-foreground hover:bg-selected',
          )}
        >
          <FileText size={13} />
          <span>Transcript</span>
        </button>
      )}

      <button
        type="button"
        aria-label="Right side"
        aria-pressed={rightOpen}
        title={`Right side  ${RIGHT_SIDE_KEY}`}
        onClick={onToggleRight}
        className={cn(BUTTON, 'px-1.5 bg-transparent hover:bg-selected', rightOpen ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')}
      >
        <RightSideIcon open={rightOpen} />
      </button>
    </div>
  );
}
