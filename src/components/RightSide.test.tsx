import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RightSide, { RightEdge } from './RightSide';
import type { RightTab } from '@/lib/right-side';

afterEach(cleanup);

const views: Record<RightTab, React.ReactNode> = {
  transcript: <p>the transcript</p>,
  changes: <p>the changes</p>,
  files: <p>the files</p>,
  recap: <p>the recap</p>,
  details: <p>the details</p>,
};

describe('RightSide', () => {
  it('holds the five views as tabs, in order, one on screen at a time', () => {
    const onSelect = vi.fn();
    render(<RightSide tab="files" width={420} views={views} onSelect={onSelect} />);
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('aria-label')))
      .toEqual(['Transcript', 'Changes', 'Files', 'Recap', 'Details']);
    expect(screen.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('the files')).toBeVisible();
    expect(screen.getByText('the recap')).not.toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'Recap' }));
    expect(onSelect).toHaveBeenCalledWith('recap');
  });

  it('has no close on any tab: these views always live here', () => {
    render(<RightSide tab="recap" width={420} views={views} onSelect={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /close/i })).toBeNull();
  });

  it('keeps every label at 340px, and only the active one when narrower', () => {
    const { rerender } = render(<RightSide tab="details" width={340} views={views} onSelect={vi.fn()} />);
    expect(screen.getByRole('tab', { name: 'Changes' })).toHaveTextContent('Changes');
    rerender(<RightSide tab="details" width={300} views={views} onSelect={vi.fn()} />);
    expect(screen.getByRole('tab', { name: 'Changes' })).toHaveTextContent('');
    expect(screen.getByRole('tab', { name: 'Details' })).toHaveTextContent('Details');
  });
});

describe('RightEdge', () => {
  const edge = () => screen.getByRole('button', { name: 'Show the right side' });

  it('makes the pointer dwell before it opens anything', () => {
    vi.useFakeTimers();
    try {
      const onPeek = vi.fn();
      render(<RightEdge onPeek={onPeek} hover onDragStart={vi.fn()} />);
      // The right edge is on the way to a scrollbar or a window button, so
      // crossing it is not a request.
      fireEvent.mouseEnter(edge());
      act(() => { vi.advanceTimersByTime(299); });
      expect(onPeek).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(1); });
      expect(onPeek).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the wait when the pointer leaves again', () => {
    vi.useFakeTimers();
    try {
      const onPeek = vi.fn();
      render(<RightEdge onPeek={onPeek} hover onDragStart={vi.fn()} />);
      fireEvent.mouseEnter(edge());
      fireEvent.mouseLeave(edge());
      act(() => { vi.advanceTimersByTime(600); });
      expect(onPeek).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('with the hover look off in Settings, hovering does nothing and a click still shows it', () => {
    vi.useFakeTimers();
    try {
      const onPeek = vi.fn();
      render(<RightEdge onPeek={onPeek} hover={false} onDragStart={vi.fn()} />);
      fireEvent.mouseEnter(edge());
      act(() => { vi.advanceTimersByTime(600); });
      expect(onPeek).not.toHaveBeenCalled();
      fireEvent.click(edge());
      expect(onPeek).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens on focus, so the keyboard never waits out a pointer delay', () => {
    const onPeek = vi.fn();
    render(<RightEdge onPeek={onPeek} hover onDragStart={vi.fn()} />);
    fireEvent.focus(edge());
    expect(onPeek).toHaveBeenCalledTimes(1);
  });

  it('a press starts a drag, which can pull the side back open', () => {
    const onDragStart = vi.fn();
    render(<RightEdge onPeek={vi.fn()} hover onDragStart={onDragStart} />);
    fireEvent.mouseDown(edge(), { button: 0 });
    expect(onDragStart).toHaveBeenCalled();
  });
});
