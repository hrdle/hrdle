/**
 * The smallest grid a pane is made by moving a divider, whether dragged or by
 * keyboard; its strip is not counted. A pane already smaller is left as it is.
 */
export const MIN_PANE_CELLS = { cols: 10, rows: 3 };

/**
 * The least share of a split either side keeps. Far under what a divider can be
 * moved to, which is a number of cells: this only keeps a side from being
 * nothing at all.
 */
const MIN_SPLIT_SHARE = 0.01;

/** A split's share as both the server and the client's prediction of it hold it. */
export function clampSplitShare(share: number): number {
  return Math.min(1 - MIN_SPLIT_SHARE, Math.max(MIN_SPLIT_SHARE, share));
}
