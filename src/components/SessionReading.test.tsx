import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ipc');
vi.mock('@/lib/file-search', () => ({ searchFiles: vi.fn(() => Promise.resolve([])) }));

import * as ipc from '@/lib/ipc';
import { settleConfirm, usePendingConfirm } from '@/lib/confirm';
import { draftOf, dropDraft, keepDraft } from '@/lib/drafts';
import { searchFiles } from '@/lib/file-search';
import type { Tab } from '@/types';
import { OpenFiles, SessionFiles } from './SessionReading';

afterEach(() => { cleanup(); dropDraft('/p/a.txt'); });

const Asked = () => <p data-testid="asked">{usePendingConfirm()?.title}</p>;

describe('closing a file', () => {
  it('asks before it discards an unsaved edit, and only then', async () => {
    vi.mocked(ipc.readFile).mockResolvedValue('x');
    const onClose = vi.fn();
    render(<><Asked /><OpenFiles files={[{ dir: '/p', path: '/p/a.txt' }]} active="/p/a.txt" visible onPick={() => {}} onClose={onClose} onOpenFile={() => {}} /></>);
    keepDraft('/p/a.txt', { text: 'mine', base: 'x' });
    fireEvent.click(screen.getByLabelText('Close a.txt'));
    await waitFor(() => expect(screen.getByTestId('asked')).toHaveTextContent('Close a.txt?'));
    settleConfirm(false);
    await waitFor(() => expect(screen.getByTestId('asked')).toHaveTextContent(''));
    expect(onClose).not.toHaveBeenCalled();
    expect(draftOf('/p/a.txt')?.text).toBe('mine');

    fireEvent.click(screen.getByLabelText('Close a.txt'));
    settleConfirm(true);
    await waitFor(() => expect(onClose).toHaveBeenCalledWith('/p/a.txt'));
    expect(draftOf('/p/a.txt')).toBeUndefined();
  });
});

describe('Find files', () => {
  it('is not started over by a render', async () => {
    vi.mocked(ipc.listDir).mockResolvedValue([]);
    const files = { open: [], active: null };
    const ui = () => <SessionFiles session={{ id: 's', cwd: '/p' } as Tab} files={files} visible onOpenFile={() => {}} onClose={() => {}} />;
    const { rerender } = render(ui());
    fireEvent.change(screen.getByPlaceholderText('Find files'), { target: { value: 'abc' } });
    rerender(ui());
    rerender(ui());
    await waitFor(() => expect(screen.getByText(/No files match/)).toBeInTheDocument());
    expect(searchFiles).toHaveBeenCalledTimes(1);
  });
});
