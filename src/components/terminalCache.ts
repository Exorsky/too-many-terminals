import type { Terminal as XTerm } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import type { WebglAddon } from '@xterm/addon-webgl';
import type { IDisposable } from '@xterm/xterm';
import * as ipc from '@/lib/ipc';

export interface CachedTerminal {
  term: XTerm;
  fitAddon: FitAddon;
  onDataDisposable: IDisposable;
  webglAddon?: WebglAddon;
}

/** xterm instances live here, keyed by tab id, so they survive React
 *  unmounts (hidden tabs keep buffering output). */
export const terminalCache = new Map<string, CachedTerminal>();

/** Output that arrived before the xterm instance was mounted. */
const pendingWrites = new Map<string, Uint8Array[]>();

/** Route pty output to the tab's terminal, buffering if it isn't mounted yet. */
export function writeToTerminal(tabId: string, data: Uint8Array): void {
  const cached = terminalCache.get(tabId);
  if (cached) {
    cached.term.write(data);
  } else {
    const pending = pendingWrites.get(tabId) ?? [];
    pending.push(answerCursorQueries(tabId, data));
    pendingWrites.set(tabId, pending);
  }
}

const CURSOR_QUERY = [0x1b, 0x5b, 0x36, 0x6e]; // ESC [ 6 n

/** On Windows the pty is a ConPTY made with INHERIT_CURSOR: before the
 *  program even starts, it asks the terminal where the cursor is and waits
 *  for the answer. A session opened in the background (`tmt start`) has no
 *  xterm yet to answer, so it would sit there until someone looks at it.
 *  Answer for it — top-left, as a fresh terminal would — and drop the query
 *  so xterm doesn't answer it a second time when the buffer is replayed.
 *  ponytail: a query split across two reads isn't caught; ConPTY sends it whole. */
function answerCursorQueries(tabId: string, data: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (CURSOR_QUERY.every((b, k) => data[i + k] === b)) {
      ipc.writeToPty(tabId, '\x1b[1;1R');
      i += CURSOR_QUERY.length - 1;
    } else {
      out.push(data[i]);
    }
  }
  return out.length === data.length ? data : Uint8Array.from(out);
}

/** Flush buffered output into a freshly created terminal. */
export function flushPendingWrites(tabId: string, term: XTerm): void {
  const buffered = pendingWrites.get(tabId);
  if (!buffered) return;
  for (const data of buffered) term.write(data);
  pendingWrites.delete(tabId);
}

/** Tear down a tab's terminal (on tab close). */
export function disposeTerminal(tabId: string): void {
  const cached = terminalCache.get(tabId);
  if (!cached) return;
  terminalCache.delete(tabId);
  pendingWrites.delete(tabId);
  cached.onDataDisposable.dispose();
  cached.webglAddon?.dispose();
  cached.term.dispose();
}
