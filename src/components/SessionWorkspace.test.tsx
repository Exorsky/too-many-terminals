import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { useReducer } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ipc');
vi.mock('./Terminal', () => ({
  default: ({ tabId, isVisible, focused }: { tabId: string; isVisible: boolean; focused: boolean }) =>
    <div data-testid={`term-${tabId}`} data-visible={String(isVisible)} data-focused={String(focused)} />,
}));

import { DEFAULT_ARRANGEMENT, viewFor, viewReducer, type ViewAction } from '@/lib/session-view';
import type { Tab } from '@/types';
import SessionWorkspace from './SessionWorkspace';

const session = { id: 's', kind: 'claude', name: 'Sample', cwd: '/proj', status: 'idle' } as Tab;

function Workspace({ start = [], kind = 'claude' }: { start?: ViewAction[]; kind?: Tab['kind'] }) {
  const [view, act] = useReducer(viewReducer, null, () => start.reduce(viewReducer, viewFor(kind, DEFAULT_ARRANGEMENT)));
  return (
    <SessionWorkspace
      session={{ ...session, kind }} view={view} active changes={4} claudeBar
      views={{ transcript: <p>transcript</p>, changes: <p>changes</p>, files: <p>files</p>, recap: <p>recap</p>, details: <p>details</p> }}
      onAction={act} onInterrupt={() => {}} onCloseShell={(n) => act({ type: 'closeShell', n })}
    />
  );
}

afterEach(cleanup);

const tab = (name: string) => screen.getByRole('tab', { name });
const open = () => screen.getAllByRole('tab', { selected: true }).map((t) => t.dataset.viewTab);
const strip = () => screen.getAllByRole('tab').map((t) => t.dataset.viewTab);
const view = (name: string) => document.querySelector(`[data-view="${name}"]`) as HTMLElement;
const box = (el: Element) => { const { left, top, width, height } = (el as HTMLElement).style; return { left, top, width, height }; };
const preview = () => document.querySelector('[data-drop-preview]');
const dataTransfer = { setData: () => {}, effectAllowed: '', dropEffect: '' };

/** A drag event at a point of a 400×200 box. */
function at(type: 'dragOver' | 'drop', el: Element, x: number, y: number) {
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 }) as DOMRect;
  const e = createEvent[type](el, { dataTransfer });
  Object.defineProperty(e, 'clientX', { value: x });
  Object.defineProperty(e, 'clientY', { value: y });
  fireEvent(el, e);
}

describe('the strip', () => {
  it('counts shells and changed files, and has no × on a tab', () => {
    render(<Workspace start={[{ type: 'newShell', edge: 'right' }, { type: 'newShell', edge: 'right' }]} />);
    expect(tab('Shell').querySelector('[data-count]')).toHaveTextContent('2');
    expect(tab('Changes').querySelector('[data-count]')).toHaveTextContent('4');
    expect(tab('Files').querySelector('[data-count]')).toBeNull();
    expect(screen.queryByLabelText(/back to one view/)).toBeNull();
  });

  it('a click shows, ⌥-click puts beside, a click replaces, × goes back to one', () => {
    render(<Workspace />);
    fireEvent.click(tab('Transcript'));
    expect(open()).toEqual(['transcript']);
    fireEvent.click(tab('Claude'));
    fireEvent.click(tab('Transcript'), { altKey: true });
    expect(open()).toEqual(['claude', 'transcript']);
    fireEvent.click(tab('Files'));
    expect(open()).toEqual(['claude', 'files']);
    fireEvent.click(screen.getByLabelText('Close Files, back to one view'));
    expect(open()).toEqual(['claude']);
  });

  it('the Claude tab only gives it the keyboard while two are up', () => {
    render(<Workspace start={[{ type: 'beside', tab: 'shell' }]} />);
    expect(screen.getByTestId('term-s').dataset.focused).toBe('false');
    fireEvent.click(tab('Claude'));
    expect(open()).toEqual(['claude', 'shell']);
    expect(screen.getByTestId('term-s').dataset.focused).toBe('true');
  });

  it('works from the keyboard', () => {
    render(<Workspace />);
    fireEvent.keyDown(tab('Files'), { key: 'Enter' });
    expect(open()).toEqual(['files']);
  });

  it('dragging along it reorders', () => {
    render(<Workspace />);
    screen.getAllByRole('tab').forEach((t, i) => {
      t.getBoundingClientRect = () => ({ left: i * 50, width: 50 }) as DOMRect;
    });
    fireEvent.dragStart(tab('Recap'), { dataTransfer });
    at('dragOver', screen.getByRole('tablist'), 60, 10);
    expect(document.querySelector('[data-drop-line]')).not.toBeNull();
    at('drop', screen.getByRole('tablist'), 60, 10);
    expect(strip().slice(0, 3)).toEqual(['claude', 'recap', 'transcript']);
    expect(open()).toEqual(['claude']);
  });
});

describe('dropping a tab on the content', () => {
  it.each([
    ['left', 5, 100], ['right', 395, 100], ['bottom', 200, 195],
  ] as const)('on the %s: the preview is the box it then fills', (side, x, y) => {
    render(<Workspace />);
    fireEvent.dragStart(tab('Files'), { dataTransfer });
    const zone = document.querySelector('[data-view-drop]')!;
    at('dragOver', zone, x, y);
    const shape = box(preview()!);
    expect(preview()).toHaveTextContent(/^$/);
    at('drop', zone, x, y);
    expect(open()).toEqual(['claude', 'files']);
    expect(box(view('files'))).toEqual(shape);
    expect(shape).toEqual({
      left: { left: '0%', top: '0%', width: '50%', height: '100%' },
      right: { left: '50%', top: '0%', width: '50%', height: '100%' },
      bottom: { left: '0%', top: '50%', width: '100%', height: '50%' },
    }[side]);
    // Claude has the rest, and the drop targets are gone.
    expect(box(view('claude'))).not.toEqual(shape);
    expect(document.querySelector('[data-view-drop]')).toBeNull();
  });

  it('Claude alone has nothing to sit beside, so it takes no drop', () => {
    render(<Workspace />);
    fireEvent.dragStart(tab('Claude'), { dataTransfer });
    expect(document.querySelector('[data-view-drop]')).toBeNull();
  });

  it('the seam resizes the two', () => {
    render(<Workspace start={[{ type: 'beside', tab: 'files' }]} />);
    const views = document.querySelector('[data-session-views]')!;
    views.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200 }) as DOMRect;
    fireEvent.mouseDown(screen.getByTitle('Drag to resize'));
    fireEvent.mouseMove(window, { clientX: 100, clientY: 50 });
    fireEvent.mouseUp(window);
    expect(box(view('claude')).width).toBe('25%');
    expect(box(view('files'))).toMatchObject({ left: '25%', width: '75%' });
  });
});

describe('what stays mounted', () => {
  it('Claude and the shells always; the other views once opened', () => {
    render(<Workspace start={[{ type: 'newShell', edge: 'right' }]} />);
    const claude = screen.getByTestId('term-s');
    const shell = screen.getByTestId('term-s::shell:1');
    expect(claude.dataset.visible).toBe('false');
    expect(screen.queryByText('files')).toBeNull();
    expect(screen.queryByText('recap')).toBeNull();
    fireEvent.click(tab('Files'));
    fireEvent.click(tab('Claude'));
    expect(screen.getByTestId('term-s')).toBe(claude);
    expect(screen.getByTestId('term-s::shell:1')).toBe(shell);
    expect(shell.dataset.visible).toBe('false');
    expect(screen.getByText('files')).not.toBeVisible();
  });
});

describe('shells', () => {
  const two: ViewAction[] = [{ type: 'newShell', edge: 'right' }, { type: 'newShell', edge: 'right' }];
  const shell = (n: number) => document.querySelector(`[data-shell="${n}"]`) as HTMLElement;

  it.each([
    ['left', 5, 100], ['right', 395, 100], ['top', 200, 5], ['bottom', 200, 195],
  ] as const)('dragged by its header to the %s of another, the preview is where it lands', (_side, x, y) => {
    render(<Workspace start={two} />);
    const terminal = screen.getByTestId('term-s::shell:2');
    fireEvent.dragStart(shell(2).querySelector('[data-shell-header]')!, { dataTransfer });
    const zone = document.querySelector('[data-shell-drop="1"]')!;
    at('dragOver', zone, x, y);
    const shape = box(preview()!);
    at('drop', zone, x, y);
    expect(box(shell(2))).toEqual(shape);
    expect(preview()).toBeNull();
    // Moved, not restarted.
    expect(screen.getByTestId('term-s::shell:2')).toBe(terminal);
  });

  it('splits from its header, the shell you pressed on', () => {
    render(<Workspace start={two} />);
    const button = screen.getByLabelText('Split Shell down');
    fireEvent.mouseDown(button);
    fireEvent.click(button);
    expect(box(shell(1))).toEqual({ left: '0%', top: '0%', width: '50%', height: '50%' });
    expect(box(shell(3))).toEqual({ left: '0%', top: '50%', width: '50%', height: '50%' });
  });

  it('is renamed in its header; Escape keeps the old name', () => {
    render(<Workspace start={two} />);
    fireEvent.click(screen.getByLabelText('Rename Shell 2'));
    const input = screen.getByLabelText('Shell name');
    fireEvent.change(input, { target: { value: 'logs' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(shell(2)).toHaveTextContent('logs');
    fireEvent.click(screen.getByLabelText('Rename logs'));
    fireEvent.change(screen.getByLabelText('Shell name'), { target: { value: 'other' } });
    fireEvent.keyDown(screen.getByLabelText('Shell name'), { key: 'Escape' });
    expect(shell(2)).toHaveTextContent('logs');
  });

  it('a shell session shows its own process as its first shell', () => {
    render(<Workspace kind="shell" />);
    expect(strip()).toEqual(['shell', 'changes', 'files', 'details']);
    expect(screen.getByTestId('term-s').dataset.visible).toBe('true');
  });
});
