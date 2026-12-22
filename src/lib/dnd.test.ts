import { describe, expect, it } from 'vitest';
import { nearestEdge } from './dnd';

const box = { left: 100, top: 50, width: 400, height: 200 };
const at = (x: number, y: number) => ({ clientX: 100 + x, clientY: 50 + y });

describe('nearestEdge', () => {
  it('answers with the nearest edge, as a share of the box', () => {
    const all = ['left', 'right', 'top', 'bottom'] as const;
    expect(nearestEdge(at(10, 100), box, all)).toBe('left');
    expect(nearestEdge(at(390, 100), box, all)).toBe('right');
    expect(nearestEdge(at(200, 5), box, all)).toBe('top');
    expect(nearestEdge(at(200, 195), box, all)).toBe('bottom');
    // 400x200: at (8, 20) the left edge is 2% away and the top 10%.
    expect(nearestEdge(at(8, 20), box, all)).toBe('left');
  });

  it('only answers with an edge that was offered', () => {
    expect(nearestEdge(at(250, 2), box, ['left', 'right', 'bottom'])).toBe('right');
    expect(nearestEdge(at(150, 199), box, ['left', 'right'])).toBe('left');
  });

  it('survives a zero-sized box', () => {
    expect(nearestEdge(at(0, 0), { ...box, width: 0, height: 0 }, ['left', 'right'])).toBe('left');
  });
});
