import type { Edge } from './split-tree';

/** Set on a tab or shell-header drag. The browser needs some payload to start
 *  one; what is dragged is React state, since a drag never leaves the session. */
export const VIEW_MIME = 'application/x-tmt-view';

/** The key that opens a tab beside instead of replacing. */
export const ALT_KEY = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? '⌥' : 'Alt';

/** Which of `edges` the pointer is nearest to, each distance taken as a share
 *  of the box. Every point of the box answers, so a drop always means something. */
export function nearestEdge<E extends Edge>(
  point: { clientX: number; clientY: number },
  box: { left: number; top: number; width: number; height: number },
  edges: readonly E[],
): E {
  const x = (point.clientX - box.left) / (box.width || 1);
  const y = (point.clientY - box.top) / (box.height || 1);
  const far: Record<Edge, number> = { left: x, right: 1 - x, top: y, bottom: 1 - y };
  return edges.reduce((best, e) => (far[e] < far[best] ? e : best));
}
