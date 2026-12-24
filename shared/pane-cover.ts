import type { PaneCover, PaneFit } from './types';

/**
 * The least a pane beside the keyboard is left: fewer rows or columns than
 * this is not a terminal anyone can read, so a rectangle this size wins over a
 * larger one that is not, and when a pane would have none the keyboard goes
 * above or below the panes instead (`coverLayout`).
 */
export const MIN_PANE_ROWS = 5;
export const MIN_PANE_COLS = 30;

/** Whether a part of `cols` x `rows` is one a pane can be left with. */
export function usablePart(part: { cols: number; rows: number }): boolean {
  return part.rows >= MIN_PANE_ROWS && part.cols >= MIN_PANE_COLS;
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

/** The rows `cover` takes from the window when it lies over the panes. */
export function rowsOver(cover: PaneCover): number {
  return cover.over ?? cover.rows;
}

export function sameCover(a: PaneCover | undefined, b: PaneCover | undefined): boolean {
  const ra = a && a.rows > 0 ? a : undefined;
  const rb = b && b.rows > 0 ? b : undefined;
  if (!ra || !rb) return !ra && !rb;
  return ra.edge === rb.edge && ra.rows === rb.rows && rowsOver(ra) === rowsOver(rb) && ra.col0 === rb.col0 && ra.col1 === rb.col1;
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
 * not reach the pane or leaves it nothing.
 */
export function coverFit(rect: CellRect, cols: number, rows: number, cover: PaneCover | undefined): PaneFit | null {
  if (!cover || cover.rows <= 0 || cover.col1 <= cover.col0) return null;
  const top = cover.edge === 'bottom' ? rows - rowsOver(cover) : 0;
  const bottom = cover.edge === 'bottom' ? rows : Math.min(rows, rowsOver(cover));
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

/** Whether `cover` reaches a pane at `rect`. */
function coverReaches(rect: CellRect, cols: number, rows: number, cover: PaneCover): boolean {
  if (cover.rows <= 0 || cover.col1 <= cover.col0) return false;
  const top = cover.edge === 'bottom' ? rows - rowsOver(cover) : 0;
  const bottom = cover.edge === 'bottom' ? rows : Math.min(rows, rowsOver(cover));
  return (
    Math.min(cols, cover.col1) > rect.x &&
    Math.max(0, cover.col0) < rect.x + rect.width &&
    bottom > rect.y &&
    top < rect.y + rect.height
  );
}

/**
 * How panes at `rects` are laid out in a window `cols` x `rows` whose keyboard
 * would cover `cover`: over them, each pane it reaches taking its part
 * (`coverFit`), while every such pane has a usable one; otherwise above or
 * below them, the window `cover.rows` shorter and no cover (`declined`), so no
 * pane is hidden and none is given a few rows.
 *
 * `wasDeclined` is how it was laid out last. Beside the panes, the client can
 * only estimate the cover they would have, and its measurement once over them
 * comes to a cell either way of that; so coming back over them is judged with
 * the cover a cell larger on every side, and whatever passes that still
 * passes the measured one, which is how it stays rather than going back.
 */
export function coverLayout(
  rects: Iterable<CellRect>,
  cols: number,
  rows: number,
  cover: PaneCover | undefined,
  wasDeclined = false,
): { cols: number; rows: number; cover?: PaneCover; declined: boolean } {
  if (!cover) return { cols, rows, declined: false };
  const judged = wasDeclined
    ? { ...cover, over: rowsOver(cover) + 1, col0: Math.max(0, cover.col0 - 1), col1: Math.min(cols, cover.col1 + 1) }
    : cover;
  for (const rect of rects) {
    if (!coverReaches(rect, cols, rows, judged)) continue;
    const fit = coverFit(rect, cols, rows, judged);
    if (!fit || !usablePart(fit)) {
      return { cols, rows: Math.max(1, rows - cover.rows), declined: true };
    }
  }
  return { cols, rows, cover, declined: false };
}
