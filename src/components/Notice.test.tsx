import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '@/lib/ipc';
import Notice, { notice } from './Notice';
import { exportWithNotice } from './SessionMenu';

vi.mock('@/lib/ipc', () => ({ exportSession: vi.fn() }));

afterEach(() => { cleanup(); act(() => notice.clear()); vi.useRealTimers(); });

describe('Notice', () => {
  it('shows busy only after a blink, then where the export went', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    vi.mocked(ipc.exportSession).mockImplementation(async (_d, _s, onPicked) => {
      onPicked?.('C:\\Users\\me\\abc.jsonl');
      await new Promise<void>((r) => { finish = r; });
      return 'C:\\Users\\me\\abc.jsonl';
    });
    render(<Notice />);
    const run = exportWithNotice('/p', 'abc');
    expect(screen.queryByRole('status')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(250); });
    expect(screen.getByRole('status').textContent).toContain('Exporting the session…');
    await act(async () => { finish(); await run; });
    expect(screen.getByRole('status').textContent).toContain('Exported to abc.jsonl');
    await act(async () => { vi.advanceTimersByTime(4100); });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says why an export failed, and nothing when the dialog is cancelled', async () => {
    render(<Notice />);
    vi.mocked(ipc.exportSession).mockResolvedValueOnce(null);
    await act(() => exportWithNotice('/p', 'abc'));
    expect(screen.queryByRole('status')).toBeNull();
    vi.mocked(ipc.exportSession).mockRejectedValueOnce('disk full');
    await act(() => exportWithNotice('/p', 'abc'));
    expect(screen.getByRole('status').textContent).toBe("Couldn't export: disk full");
  });
});
