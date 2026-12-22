import { act as flush, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { useReducer, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ipc');
vi.mock('./Terminal', () => ({
  default: ({ tabId, isVisible, focused }: { tabId: string; isVisible: boolean; focused: boolean }) =>
    <div data-testid={`term-${tabId}`} data-visible={String(isVisible)} data-focused={String(focused)} />,
}));

import { DEFAULT_ARRANGEMENT, viewFor, viewReducer, type SessionView, type ViewAction } from '@/lib/session-view';
import type { Tab } from '@/types';
import SessionWorkspace from './SessionWorkspace';

const session = { id: 's', kind: 'claude', name: 'Sample', cwd: '/proj', status: 'idle' } as Tab;

function Workspace({ start = [], kind = 'claude' }: { start?: ViewAction[]; kind?: Tab['kind'] }) {
  const box = useRef<HTMLDivElement>(null);
  const [view, act] = useReducer(
    (v: SessionView, a: ViewAction) => viewReducer(v, a, box.current?.getBoundingClientRect()), null,
    () => start.reduce((v, a) => viewReducer(v, a), viewFor(kind, DEFAULT_ARRANGEMENT)),
  );
  return (
    <SessionWorkspace
      session={{ ...session, kind }} view={view} box={box} active changes={4} claudeBar
      views={{ transcript: <p>transcript</p>, changes: <p>changes</p>, files: <p>files</p>, recap: <p>recap</p>, details: <p>details</p> }}
      onAction={act} onInterrupt={() => {}} onCloseShell={(n) => act({ type: 'closeShell', n })}
    />
  );
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const tab = (name: string) => screen.getByRole('tab', { name });
const open = () => screen.getAllByRole('tab', { selected: true }).map((t) => t.dataset.viewTab);
const strip = () => screen.getAllByRole('tab').map((t) => t.dataset.viewTab);
const view = (name: string) => document.querySelector(`[data-view="${name}"]`) as HTMLElement;
const box = (el: Element) => { const { left, top, width, height } = (el as HTMLElement).style; return { left, top, width, height }; };
const content = () => document.querySelector('[data-session-views]') as HTMLElement;
const preview = () => document.querySelector('[data-drop-preview]');
const dataTransfer = { setData: () => {}, effectAllowed: '', dropEffect: '' };

/** A drag event at a point of a 1400×800 box. */
function at(type: 'dragOver' | 'drop', el: Element, x: number, y: number, [W, H] = [1400, 800]) {
  content().getBoundingClientRect = () => ({ left: 0, top: 0, width: W, height: H }) as DOMRect;
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: W, height: H, right: W, bottom: H }) as DOMRect;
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
    expect(screen.queryByLabelText('Back to Claude alone')).toBeNull();
    expect(document.querySelector('[data-view-header]')).toBeNull();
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
    fireEvent.click(screen.getByLabelText('Back to Claude alone'));
    expect(open()).toEqual(['claude']);
  });

  it('the Claude tab only gives it the keyboard while two are up', () => {
    render(<Workspace start={[{ type: 'beside', tab: 'shell' }]} />);
    expect(screen.getByTestId('term-s').dataset.focused).toBe('false');
    fireEvent.click(tab('Claude'));
    expect(open()).toEqual(['claude', 'shell']);
    expect(screen.getByTestId('term-s').dataset.focused).toBe('true');
    expect(document.querySelectorAll('[data-focused]:is([data-view-header], [data-shell-header])')).toHaveLength(1);
    expect(view('claude').querySelector('[data-view-header][data-focused]')).not.toBeNull();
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

describe('dropping a view on the content', () => {
  /** Drag a tab, or an open view by its header, and drop it at a point. */
  const drag = async (el: Element, x: number, y: number, size?: [number, number]) => {
    fireEvent.dragStart(el, { dataTransfer });
    await flush(() => new Promise<void>((r) => { setTimeout(r); })); // a header's drag starts a tick later
    const zone = document.querySelector('[data-view-drop]')!;
    at('dragOver', zone, x, y, size);
    const shape = preview() && box(preview()!);
    expect(preview()?.textContent ?? '').toBe('');
    at('drop', zone, x, y, size);
    fireEvent.dragEnd(el, { dataTransfer });
    expect(document.querySelector('[data-view-drop]')).toBeNull();
    expect(preview()).toBeNull();
    return shape;
  };
  const header = (name: string) => view(name).querySelector('[data-view-header], [data-shell-header]')!;

  it('builds Claude top left, Shell under it, Transcript on the right', async () => {
    render(<Workspace />);
    const claude = screen.getByTestId('term-s');
    // Each preview is the box the view then fills.
    expect(await drag(tab('Transcript'), 1300, 400)).toEqual({ left: '50%', top: '0%', width: '50%', height: '100%' });
    expect(box(view('transcript'))).toEqual({ left: '50%', top: '0%', width: '50%', height: '100%' });
    expect(await drag(tab('Shell'), 350, 700)).toEqual({ left: '0%', top: '50%', width: '50%', height: '50%' });
    expect(box(view('shell'))).toEqual({ left: '0%', top: '50%', width: '50%', height: '50%' });
    expect(box(view('claude'))).toEqual({ left: '0%', top: '0%', width: '50%', height: '50%' });

    // Then by its header to the outer edge: Shell along the whole bottom.
    const shell = screen.getByTestId('term-s::shell:1');
    const shape = await drag(header('shell'), 350, 795);
    expect(shape).toEqual({ left: '0%', top: '50%', width: '100%', height: '50%' });
    expect(box(view('shell'))).toEqual(shape);
    // Moved, not restarted.
    expect(screen.getByTestId('term-s::shell:1')).toBe(shell);
    expect(screen.getByTestId('term-s')).toBe(claude);
  });

  it('on the centre of a view replaces it; on Claude\'s, nothing', async () => {
    render(<Workspace start={[{ type: 'beside', tab: 'files' }]} />);
    expect(await drag(tab('Changes'), 1050, 400)).toEqual(box(view('changes')));
    expect(open()).toEqual(['claude', 'changes']);
    expect(await drag(tab('Files'), 350, 400)).toBeNull();
    expect(open()).toEqual(['claude', 'changes']);
  });

  it('that does not fit shows no preview and does nothing', async () => {
    render(<Workspace start={[{ type: 'beside', tab: 'files' }]} />);
    expect(await drag(tab('Changes'), 995, 300, [1000, 600])).toBeNull();
    expect(open()).toEqual(['claude', 'files']);
    // Refused is not a first drag done.
    expect(document.querySelector('[data-drag-hint]')).not.toBeNull();
  });

  it('× in a header takes the view off, and its neighbour the room', () => {
    render(<Workspace start={[{ type: 'beside', tab: 'shell' }]} />);
    const shell = screen.getByTestId('term-s::shell:1');
    fireEvent.click(screen.getByLabelText('Take Shell off screen'));
    expect(open()).toEqual(['claude']);
    expect(box(view('claude')).width).toBe('100%');
    expect(screen.getByTestId('term-s::shell:1')).toBe(shell);
    expect(document.querySelector('[data-view-header]')).toBeNull();
  });

  it('the seam resizes the two', () => {
    render(<Workspace start={[{ type: 'beside', tab: 'files' }]} />);
    content().getBoundingClientRect = () => ({ left: 0, top: 0, width: 1400, height: 800 }) as DOMRect;
    fireEvent.mouseDown(screen.getByTitle('Drag to resize'));
    fireEvent.mouseMove(window, { clientX: 1050, clientY: 50 });
    fireEvent.mouseUp(window);
    expect(box(view('claude')).width).toBe('75%');
    expect(box(view('files'))).toMatchObject({ left: '75%', width: '25%' });
  });
});

describe('finding out that tabs can be dragged', () => {
  const hint = () => document.querySelector('[data-drag-hint]');

  it('the tip goes with the first drag that lands, for good', () => {
    render(<Workspace />);
    expect(hint()).not.toBeNull();
    fireEvent.dragStart(tab('Files'), { dataTransfer });
    at('drop', document.querySelector('[data-view-drop]')!, 1300, 400);
    expect(hint()).toBeNull();
    cleanup();
    render(<Workspace />);
    expect(hint()).toBeNull();
  });

  it('or when dismissed', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByLabelText('Dismiss the tip'));
    expect(hint()).toBeNull();
    cleanup();
    render(<Workspace />);
    expect(hint()).toBeNull();
  });

  it('the tooltip says so, and the right-click menu does the same', async () => {
    render(<Workspace />);
    expect(tab('Files').title).toContain('Drag to split · Alt-click to open beside');
    const pick = async (on: Element, item: string) => {
      fireEvent.contextMenu(on);
      fireEvent.click(await screen.findByRole('menuitem', { name: item }));
    };
    await pick(tab('Shell'), 'Open below');
    await pick(tab('Transcript'), 'Open right');
    expect(box(view('claude'))).toEqual({ left: '0%', top: '0%', width: '50%', height: '50%' });
    expect(box(view('transcript'))).toEqual({ left: '50%', top: '0%', width: '50%', height: '100%' });
    await pick(view('shell').querySelector('[data-shell-header]')!, 'Take off screen');
    expect(open()).toEqual(['claude', 'transcript']);
    fireEvent.contextMenu(tab('Files'));
    expect(await screen.findByRole('menuitem', { name: 'Take off screen' })).toHaveAttribute('aria-disabled', 'true');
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
    ['left', 5, 400], ['right', 1395, 400], ['top', 700, 5], ['bottom', 700, 795],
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

  it('has one row above it: its own header, or none when it is all there is', () => {
    render(<Workspace start={[{ type: 'beside', tab: 'shell' }]} />);
    const terminal = screen.getByTestId('term-s::shell:1');
    const headers = () => view('shell').querySelectorAll('[data-view-header], [data-shell-header]');
    expect(headers()).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('Split Shell right'));
    expect(headers()).toHaveLength(2);
    // One button for the whole view, in the top right shell.
    expect(shell(2)).toContainElement(screen.getByLabelText('Take Shell off screen'));
    fireEvent.click(screen.getByLabelText('Close Shell 2'));
    fireEvent.click(screen.getByLabelText('Take Shell off screen'));
    fireEvent.click(tab('Shell'));
    expect(open()).toEqual(['shell']);
    expect(headers()).toHaveLength(0);
    expect(screen.getByTestId('term-s::shell:1')).toBe(terminal);
    fireEvent.click(screen.getByLabelText('Split Shell down')); // now in the strip
    expect(box(shell(3))).toEqual({ left: '0%', top: '50%', width: '100%', height: '50%' });
  });

  it('splits from its header, the shell you pressed on', () => {
    render(<Workspace start={two} />);
    const button = screen.getByLabelText('Split Shell down');
    fireEvent.mouseDown(button);
    fireEvent.click(button);
    expect(box(shell(1))).toEqual({ left: '0%', top: '0%', width: '50%', height: '50%' });
    expect(box(shell(3))).toEqual({ left: '0%', top: '50%', width: '50%', height: '50%' });
  });

  it('splits the one its button names, from the keyboard too', () => {
    render(<Workspace start={two} />); // Shell 2 has the keyboard
    fireEvent.click(screen.getByLabelText('Split Shell down')); // no mouse press before it
    expect(box(shell(1))).toEqual({ left: '0%', top: '0%', width: '50%', height: '50%' });
    expect(box(shell(2)).height).toBe('100%');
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
