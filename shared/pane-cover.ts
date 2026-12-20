import type { PaneCover, PaneFit } from './types';

/**
 * The least a pane beside the keyboard is left: fewer rows or columns than
 * this is not a terminal anyone can read, so a rectangle this size wins over a
 * larger one that is not, and the client takes the keyboard off the panes
 * when a pane would have none.
 */
export const MIN_PANE_ROWS = 5;
export const MIN_PANE_COLS = 10;

/** Whether a part of `cols` x `rows` is one a pane can be left with. */
export function usablePart(part: { cols: number; rows: number }, slack = 0): boolean {
  return part.rows >= MIN_PANE_ROWS + slack && part.cols >= MIN_PANE_COLS + slack;
}

/** The part to leave a pane: the largest usable one, else the largest. */
export function pickPart<T extends { cols: number; rows: number }>(parts: T[]): T | null {
  let best: T | null = null;
  for (const p of parts) {
    if (p.cols <= 0 || p.rows <= 0) continue;
    if (!best) {
      best = p;
      continue;
    }
    const usable = usablePart(p);
    if (usable !== usablePart(best)) {
      if (usable) best = p;
      continue;
    }
    if (p.cols * p.rows > best.cols * best.rows) best = p;
  }
  return best;
}

/** A pane's place in the window, in cells. */
export interface CellRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * What `cover` leaves a pane at `rect` in a window `cols` x `rows`: of the
 * rectangles above, below, left and right of it, the largest that is usable
 * (`pickPart`), or null when it does
 * not reach the pane or leaves it nothing. A pane it would cover whole keeps
 * its rect, under the cover, rather than a PTY of one row: the client puts the
 * keyboard above or below the panes instead (`keyboardLeavesRoom`) once it sees
 * one, and a single row would have a full-screen program redraw itself into it.
 */
export function coverFit(rect: CellRect, cols: number, rows: number, cover: PaneCover | undefined): PaneFit | null {
  if (!cover || cover.rows <= 0 || cover.col1 <= cover.col0) return null;
  const top = cover.edge === 'bottom' ? rows - cover.rows : 0;
  const bottom = cover.edge === 'bottom' ? rows : Math.min(rows, cover.rows);
  const left = Math.max(0, cover.col0);
  const right = Math.min(cols, cover.col1);
  const r = { left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height };
  if (right <= r.left || left >= r.right || bottom <= r.top || top >= r.bottom) return null;
  const options: PaneFit[] = [
    { side: 'top', cols: rect.width, rows: top - r.top },
    { side: 'bottom', cols: rect.width, rows: r.bottom - bottom },
    { side: 'left', cols: left - r.left, rows: rect.height },
    { side: 'right', cols: r.right - right, rows: rect.height },
  ];
  return pickPart(options);
}
