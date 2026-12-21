/**
 * The least share of a split either side keeps. Far under what a divider can be
 * dragged to, which is a number of cells: this only keeps a side from being
 * nothing at all.
 */
const MIN_SPLIT_SHARE = 0.01;

/** A split's share as both the server and the client's prediction of it hold it. */
export function clampSplitShare(share: number): number {
  return Math.min(1 - MIN_SPLIT_SHARE, Math.max(MIN_SPLIT_SHARE, share));
}
