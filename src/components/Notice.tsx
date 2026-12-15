import { useSyncExternalStore } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

/** One line at the bottom of the window for work the person started that has
 *  no place of its own on screen (exporting a session, importing one): busy
 *  while it runs, then what came of it. One at a time; the newest wins. */
type State = { text: string; tone: 'busy' | 'done' | 'error' } | null;

let state: State = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const subs = new Set<() => void>();

function set(next: State, after?: { ms: number; then: State }) {
  clearTimeout(timer);
  state = next;
  subs.forEach((f) => f());
  if (after) timer = setTimeout(() => set(after.then), after.ms);
}

export const notice = {
  /** Shown only if the work outlasts a blink, so a fast copy doesn't flash. */
  busy: (text: string) => set(null, { ms: 200, then: { text, tone: 'busy' } }),
  done: (text: string) => { set({ text, tone: 'done' }, { ms: 4000, then: null }); },
  error: (text: string) => { set({ text, tone: 'error' }, { ms: 8000, then: null }); },
  clear: () => set(null),
};

export default function Notice() {
  const s = useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);
  if (!s) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      onClick={notice.clear}
      className={cn(
        'fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 max-w-[520px] h-8 px-3 rounded-md border bg-card text-[12.5px] shadow-lg cursor-default',
        s.tone === 'error' ? 'border-destructive/60 text-destructive' : 'border-border text-foreground',
      )}
    >
      {s.tone === 'busy' && <Loader2 size={12} className="shrink-0 animate-spin text-muted-foreground" />}
      {s.tone === 'done' && <span className="shrink-0 text-[11px] text-muted-foreground">✓</span>}
      <span className="truncate">{s.text}</span>
    </div>
  );
}
