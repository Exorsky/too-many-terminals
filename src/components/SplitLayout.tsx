import { useState, type RefObject } from 'react';
import type { Rect, SplitSeam } from '@/lib/split-tree';
import { useDragValue } from '@/lib/use-drag-value';
import { cn } from '@/lib/utils';
import Seam from './Seam';

/** A rect of fractions, as CSS. */
export const place = (r: Rect) => ({
  left: `${r.left * 100}%`, top: `${r.top * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%`,
});

/** The exact box a drop will make: never a hint in words. */
export function DropPreview({ rect }: { rect: Rect }) {
  return <div data-drop-preview className="absolute z-40 bg-primary/12 border border-primary pointer-events-none" style={place(rect)} />;
}

/** The draggable lines of a split tree laid out in `box`. */
export function SplitSeams({ box, seams, onResize }: {
  box: RefObject<HTMLDivElement | null>;
  seams: SplitSeam[];
  onResize: (path: string, frac: number) => void;
}) {
  const [seam, setSeam] = useState<SplitSeam | null>(null);
  const [resizing, startResize] = useDragValue(
    (e) => {
      const r = box.current?.getBoundingClientRect();
      if (!r || !seam) return null;
      return seam.dir === 'row'
        ? ((e.clientX - r.left) / r.width - seam.within.left) / seam.within.width
        : ((e.clientY - r.top) / r.height - seam.within.top) / seam.within.height;
    },
    (frac) => { if (seam) onResize(seam.path, frac); },
  );
  return (
    <>
      {seams.map((s) => {
        const w = s.within;
        return (
          <Seam
            key={s.path}
            orientation={s.dir === 'row' ? 'vertical' : 'horizontal'}
            dragging={resizing && seam?.path === s.path}
            onStart={() => { setSeam(s); startResize(); }}
            className="absolute"
            style={s.dir === 'row'
              ? { left: `${(w.left + w.width * s.frac) * 100}%`, top: `${w.top * 100}%`, height: `${w.height * 100}%` }
              : { top: `${(w.top + w.height * s.frac) * 100}%`, left: `${w.left * 100}%`, width: `${w.width * 100}%` }}
          />
        );
      })}
      {resizing && <div className={cn('fixed inset-0 z-50', seam?.dir === 'row' ? 'cursor-col-resize' : 'cursor-row-resize')} />}
    </>
  );
}
