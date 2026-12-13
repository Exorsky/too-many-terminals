import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ipc', () => ({ writeToPty: vi.fn() }));

import * as ipc from '@/lib/ipc';
import { flushPendingWrites, writeToTerminal } from './terminalCache';
import type { Terminal as XTerm } from '@xterm/xterm';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('a session nobody has looked at yet', () => {
  it('answers ConPTY’s cursor query itself, so the program starts', () => {
    writeToTerminal('bg', bytes('\x1b[?25l\x1b[6nhello'));
    expect(ipc.writeToPty).toHaveBeenCalledWith('bg', '\x1b[1;1R');

    // Replayed later without the query, so xterm doesn't answer it again.
    const written: string[] = [];
    flushPendingWrites('bg', { write: (d: Uint8Array) => written.push(new TextDecoder().decode(d)) } as unknown as XTerm);
    expect(written.join('')).toBe('\x1b[?25lhello');
  });
});
