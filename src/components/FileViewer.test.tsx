import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from 'codemirror';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Tab } from '@/types';

vi.mock('@/lib/ipc');

import * as ipc from '@/lib/ipc';
import { draftOf, dropDraft, keepDraft } from '@/lib/drafts';
import FileViewer from './FileViewer';

// The Source/Preview choice is remembered in localStorage, so each test starts
// from the default rather than from whatever the last one clicked.
afterEach(() => { cleanup(); localStorage.clear(); dropDraft('/proj/notes.txt'); });

function makeTab(path: string, overrides: Partial<Tab> = {}): Tab {
  return {
    id: 't1',
    kind: 'file',
    name: path.split('/').pop()!,
    shellId: null,
    cwd: '/proj',
    projectDir: '/proj',
    resumeSessionId: null,
    exited: false,
    status: 'new',
    path,
    ...overrides,
  };
}

describe('FileViewer', () => {
  it('loads the file and clears the loading state', async () => {
    vi.mocked(ipc.readFile).mockResolvedValue('console.log("hi")');
    render(<FileViewer tab={makeTab('/proj/index.ts')} isVisible />);

    expect(screen.getByText('Loading…')).toBeInTheDocument();
    await screen.findByText('Saved');
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it('shows the backend error message when the read fails', async () => {
    vi.mocked(ipc.readFile).mockRejectedValue('Not a text file');
    render(<FileViewer tab={makeTab('/proj/photo.png')} isVisible />);

    expect(await screen.findByText('Not a text file')).toBeInTheDocument();
  });

  it('shows a Source/Preview toggle only for markdown files', async () => {
    vi.mocked(ipc.readFile).mockResolvedValue('# Title');
    render(<FileViewer tab={makeTab('/proj/README.md')} isVisible />);
    expect(await screen.findByText('Preview')).toBeInTheDocument();

    cleanup();
    vi.mocked(ipc.readFile).mockResolvedValue('plain text');
    render(<FileViewer tab={makeTab('/proj/notes.txt')} isVisible />);
    await screen.findByText('Saved');
    expect(screen.queryByText('Preview')).not.toBeInTheDocument();
  });

  it('an edit left unsaved is there again when the file is opened again', async () => {
    vi.mocked(ipc.readFile).mockResolvedValue('hello');
    keepDraft('/proj/notes.txt', { text: 'hello, edited', base: 'hello' });
    const { container } = render(<FileViewer tab={makeTab('/proj/notes.txt')} isVisible />);

    expect(await screen.findByText(/Unsaved changes/)).toBeInTheDocument();
    await waitFor(() => expect(container.textContent).toContain('hello, edited'));
  });

  it('and says so if the file changed meanwhile', async () => {
    vi.mocked(ipc.readFile).mockResolvedValue('theirs');
    keepDraft('/proj/notes.txt', { text: 'mine', base: 'hello' });
    render(<FileViewer tab={makeTab('/proj/notes.txt')} isVisible />);
    expect(await screen.findByText(/Changed on disk/)).toBeInTheDocument();
  });

  it('opens a file the preview links to, resolved against the linking file', async () => {
    const onOpenFile = vi.fn();
    vi.mocked(ipc.readFile).mockResolvedValue('[arch](../architecture.md)');
    render(
      <FileViewer
        tab={makeTab('/proj/docs/features/x.md')}
        isVisible
       
        onOpenFile={onOpenFile}
      />,
    );

    await userEvent.click(await screen.findByText('Preview'));
    await userEvent.click(screen.getByRole('link', { name: 'arch' }));

    expect(onOpenFile).toHaveBeenCalledWith('/proj', '/proj/docs/architecture.md');
  });

  it('keeps the preview mounted across a switch, so it comes back where you left it', async () => {
    vi.mocked(ipc.readFile).mockResolvedValue('# Title');
    render(<FileViewer tab={makeTab('/proj/README.md')} isVisible />);

    await userEvent.click(await screen.findByText('Preview'));
    expect(screen.getByRole('heading', { name: 'Title' })).toBeInTheDocument();

    await userEvent.click(screen.getByText('Source'));
    expect(screen.getByRole('heading', { name: 'Title' })).toBeInTheDocument();
  });

  it('reopens on the half you were last reading', async () => {
    vi.mocked(ipc.readFile).mockResolvedValue('# Title');
    render(<FileViewer tab={makeTab('/proj/README.md')} isVisible />);
    await userEvent.click(await screen.findByText('Preview'));
    cleanup();

    render(<FileViewer tab={makeTab('/proj/other.md')} isVisible />);
    await screen.findByText('Saved');
    expect(screen.getByRole('heading', { name: 'Title' }).closest('.hidden')).toBeNull();
  });

  it('is hidden (display:none) when not the visible tab', async () => {
    vi.mocked(ipc.readFile).mockResolvedValue('hello');
    const { container } = render(<FileViewer tab={makeTab('/proj/notes.txt')} isVisible={false} />);

    const root = container.firstElementChild as HTMLElement;
    expect(root.style.display).toBe('none');
  });
});

describe('FileViewer, when the file changes on disk', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  async function open(text: string, tab = makeTab('/proj/notes.txt')) {
    vi.useFakeTimers();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.mocked(ipc.readFile).mockResolvedValue(text);
    const view = render(<FileViewer tab={tab} isVisible />);
    await act(async () => {});
    return view;
  }

  it('takes the new text in place, with no reopening', async () => {
    const { container } = await open('before');
    expect(container.textContent).toContain('before');

    // The session in the next pane rewrites it.
    vi.mocked(ipc.readFile).mockResolvedValue('after');
    await act(async () => { vi.advanceTimersByTime(2000); });

    expect(container.textContent).toContain('after');
    expect(container.textContent).not.toContain('before');
  });

  it('never overwrites unsaved edits — it says so and offers the swap', async () => {
    const { container } = await open('before');
    // Typed for real: nobody else says the file is dirty.
    const editor = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!;
    act(() => editor.dispatch({ changes: { from: 0, to: 6, insert: 'mine' } }));
    expect(screen.getByText(/Unsaved changes/)).toBeInTheDocument();

    vi.mocked(ipc.readFile).mockResolvedValue('theirs');
    await act(async () => { vi.advanceTimersByTime(2000); });

    expect(screen.getByText(/Changed on disk/)).toBeInTheDocument();
    expect(container.textContent).toContain('mine');
    expect(container.textContent).not.toContain('theirs');

    // ...until you ask for it.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Load the file' })); });
    expect(container.textContent).toContain('theirs');
    expect(draftOf('/proj/notes.txt')).toBeUndefined();
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });

  it('leaves a tab you are not looking at alone', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.mocked(ipc.readFile).mockResolvedValue('x');
    render(<FileViewer tab={makeTab('/proj/notes.txt')} isVisible={false} />);
    await act(async () => {});
    const afterLoad = vi.mocked(ipc.readFile).mock.calls.length;

    await act(async () => { vi.advanceTimersByTime(10_000); });

    expect(vi.mocked(ipc.readFile).mock.calls.length).toBe(afterLoad);
  });
});
