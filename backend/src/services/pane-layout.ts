/**
 * Hrdle-owned pane layout: a binary split tree with ratios, rendered to
 * tmux-convention rects (siblings separated by one cell, children partition
 * the parent). Each client's screen is a different size from the backend's
 * own window, so the geometry the panes are sized to is decided here.
 *
 * **The wire carries cells, not the ratios, and that is the design.** A pane's
 * PTY has a whole-number size, xterm.js has to be set to exactly that size, and
 * both ends have to agree on it - so somebody has to round, and rounding twice
 * from the same ratios is how they stop agreeing. Doing it here, once, and
 * shipping the result is what makes the two agree by construction. Every client
 * wants the answer rather than the input: the desktop sizes each xterm from
 * these rects, and the phone reads a leaf's width and height for the one pane
 * it shows.
 *
 * The ratios that travel back are re-derived from these rects, which is lossy,
 * and the loss buys the frontend's ±3-cell tolerance. That tolerance has a
 * second cause a ratio wire would not remove - a CSS box divided by a
 * percentage does not land on a cell boundary either - and the other three
 * guards around it (last-write-wins, the layout-pending suppression, the
 * force-resize hatch) are about several clients and about React's render
 * timing, not about this. Measured before deciding not to migrate.
 */

import type { ExportedLayoutNode } from './backend/transport-types';
import { coverFit } from '../../../shared/pane-cover';
import { clampSplitShare, MIN_PANE_CELLS } from '../../../shared/split-share';
import type { PaneCover, TmuxLayoutNode } from '../../../shared/types';

export interface LeafNode {
  type: 'leaf';
  blockId: string; // tmux-style "%N"
}

export interface SplitNode {
  type: 'split';
  // 'h' = children side-by-side (tmux 'horizontal'), 'v' = stacked
  dir: 'h' | 'v';
  ratio: number; // share of the first child, 0.1..0.9
  /** The backend's id for this split and the ratio it last had there. Absent
   *  on a split made here that the backend's arrangement was not read for yet. */
  splitId?: string;
  backendRatio?: number;
  a: LayoutNode;
  b: LayoutNode;
}

export type LayoutNode = LeafNode | SplitNode;

export interface PaneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Convert a transport's exported split tree into a Hrdle `LayoutNode`.
 * `mapPaneId` maps a backend pane ref to the pane id the tree is keyed by,
 * returning null when the ref is unmappable. Returns null if *any* node fails to convert, so the caller
 * can fall back to a flat chain rather than render a partial/corrupt tree.
 *
 * `right`/`down` split directions map to Hrdle `h`/`v`; `first`/`second`
 * children map to `a`/`b`; the ratio is clamped into the tree's valid range.
 */
export function exportedLayoutToNode(
  node: ExportedLayoutNode,
  mapPaneId: (paneRef: string) => string | null,
): LayoutNode | null {
  if (node.type === 'pane') {
    const blockId = mapPaneId(node.pane_id);
    return blockId ? { type: 'leaf', blockId } : null;
  }
  const a = exportedLayoutToNode(node.first, mapPaneId);
  const b = exportedLayoutToNode(node.second, mapPaneId);
  if (!a || !b) return null;
  const rawRatio = Number.isFinite(node.ratio) ? node.ratio : 0.5;
  const ratio = clampSplitShare(rawRatio);
  return {
    type: 'split',
    dir: node.direction === 'right' ? 'h' : 'v',
    ratio,
    a,
    b,
    ...(node.split_id ? { splitId: node.split_id, backendRatio: node.ratio } : {}),
  };
}

function leavesOf(n: LayoutNode | null): string[] {
  if (!n) return [];
  return n.type === 'leaf' ? [n.blockId] : [...leavesOf(n.a), ...leavesOf(n.b)];
}

/** What of a tree reaches the screen. */
function shapeOf(n: LayoutNode | null): unknown {
  if (n?.type !== 'split') return n?.blockId;
  return [n.dir, n.ratio, shapeOf(n.a), shapeOf(n.b)];
}

export class PaneLayoutTree {
  private root: LayoutNode | null = null;
  private zoomedPane: string | null = null;

  /** Hydrate directly from a prebuilt tree (e.g. the backend's exported layout). */
  setInitialTree(root: LayoutNode): void {
    this.root = root;
    this.zoomedPane = null;
  }

  /** Initialize from an existing pane list (chained side-by-side, even). */
  setInitialPanes(blockIds: string[]): void {
    this.root = null;
    this.zoomedPane = null;
    for (const id of blockIds) {
      if (!this.root) {
        this.root = { type: 'leaf', blockId: id };
      } else {
        this.root = { type: 'split', dir: 'h', ratio: 0.5, a: this.root, b: { type: 'leaf', blockId: id } };
      }
    }
  }

  /**
   * Take the arrangement the backend has, and say whether that changed the
   * screen.
   *
   * The sizes stay this tree's own: a client's screen is not the backend's
   * window, and a divider dragged here is never written there. So a split that
   * is still the same one keeps its ratio, unless the backend's ratio for it
   * moved since it was last read, which is somebody dragging that divider in
   * Rex. A split that is new here starts at the backend's ratio.
   */
  adopt(next: LayoutNode): boolean {
    const before = JSON.stringify(shapeOf(this.root));
    const old: SplitNode[] = [];
    const collect = (n: LayoutNode | null): void => {
      if (n?.type !== 'split') return;
      old.push(n);
      collect(n.a);
      collect(n.b);
    };
    collect(this.root);

    const present = new Set(leavesOf(next));
    const known = new Set(this.blockIds());
    const common = (n: LayoutNode) =>
      leavesOf(n)
        .filter((id) => present.has(id) && known.has(id))
        .sort()
        .join(' ');
    const sameSplit = (n: SplitNode): SplitNode | undefined => {
      const byId = n.splitId ? old.find((o) => o.splitId === n.splitId) : undefined;
      if (byId) return byId;
      const [a, b] = [common(n.a), common(n.b)];
      if (!a || !b) return undefined;
      return old.find((o) => !o.splitId && o.dir === n.dir && common(o.a) === a && common(o.b) === b);
    };
    const carry = (n: LayoutNode): LayoutNode => {
      if (n.type === 'leaf') return n;
      const was = sameSplit(n);
      const draggedThere = was?.backendRatio !== undefined && was.backendRatio !== n.backendRatio;
      return { ...n, ratio: was && !draggedThere ? was.ratio : n.ratio, a: carry(n.a), b: carry(n.b) };
    };
    this.root = carry(next);
    if (this.zoomedPane && !present.has(this.zoomedPane)) this.zoomedPane = null;
    return JSON.stringify(shapeOf(this.root)) !== before;
  }

  /** The share the first side has of the split a pane sits directly in. */
  ratioAround(blockId: string): number | undefined {
    const find = (n: LayoutNode | null): number | undefined => {
      if (n?.type !== 'split') return undefined;
      const here = [n.a, n.b].some((c) => c.type === 'leaf' && c.blockId === blockId);
      return here ? n.ratio : (find(n.a) ?? find(n.b));
    };
    return find(this.root);
  }

  blockIds(): string[] {
    return leavesOf(this.root);
  }

  has(blockId: string): boolean {
    return this.blockIds().includes(blockId);
  }

  get zoomed(): string | null {
    return this.zoomedPane;
  }

  /** Split `target` in two; `newPane` becomes the second child. */
  split(target: string, dir: 'h' | 'v', newPane: string): void {
    // A pane.created event can race the split RPC response: reconcile may
    // have already grafted the new pane at the root via addUnknown(). Remove
    // it first so the pane ends up as a single leaf at its intended position.
    if (this.has(newPane)) {
      this.remove(newPane);
    }
    const replace = (n: LayoutNode): LayoutNode => {
      if (n.type === 'leaf') {
        if (n.blockId !== target) return n;
        return { type: 'split', dir, ratio: 0.5, a: n, b: { type: 'leaf', blockId: newPane } };
      }
      return { ...n, a: replace(n.a), b: replace(n.b) };
    };
    if (this.root) this.root = replace(this.root);
    this.zoomedPane = null;
  }

  /** Append a pane we discovered but didn't create (external split etc.). */
  addUnknown(blockId: string): void {
    if (this.has(blockId)) return;
    if (!this.root) {
      this.root = { type: 'leaf', blockId };
    } else {
      this.root = { type: 'split', dir: 'h', ratio: 0.5, a: this.root, b: { type: 'leaf', blockId } };
    }
  }

  /** Remove a pane; its sibling takes the parent's slot. */
  remove(blockId: string): void {
    const prune = (n: LayoutNode): LayoutNode | null => {
      if (n.type === 'leaf') {
        return n.blockId === blockId ? null : n;
      }
      const a = prune(n.a);
      const b = prune(n.b);
      if (a && b) return { ...n, a, b };
      return a ?? b;
    };
    if (this.root) this.root = prune(this.root);
    if (this.zoomedPane === blockId) this.zoomedPane = null;
  }

  toggleZoom(blockId: string): void {
    this.zoomedPane = this.zoomedPane === blockId ? null : blockId;
  }

  /** Explicitly zoom `blockId` (or clear zoom with `null`). Idempotent. */
  setZoom(blockId: string | null): void {
    this.zoomedPane = blockId;
  }

  /**
   * Nudge the split ratio of the nearest ancestor split matching the
   * direction. L/R adjust an 'h' split, U/D adjust a 'v' split; amount is
   * in cells relative to the total client size.
   */
  adjust(blockId: string, direction: 'L' | 'R' | 'U' | 'D', amountCells: number, totalCols: number, totalRows: number): void {
    const wantDir: 'h' | 'v' = direction === 'L' || direction === 'R' ? 'h' : 'v';
    const total = wantDir === 'h' ? totalCols : totalRows;
    if (total <= 0) return;
    const delta = (amountCells / total) * (direction === 'L' || direction === 'U' ? -1 : 1);

    // Find the deepest matching-direction split that contains the pane.
    let found: SplitNode | null = null;
    let foundInFirst = false;
    const walk = (n: LayoutNode): boolean => {
      if (n.type === 'leaf') return n.blockId === blockId;
      const inA = walk(n.a);
      const inB = inA ? false : walk(n.b);
      if ((inA || inB) && n.dir === wantDir && !found) {
        found = n;
        foundInFirst = inA;
      }
      return inA || inB;
    };
    if (this.root) walk(this.root);
    if (found) {
      const node = found as SplitNode;
      // Growing the pane means growing whichever child it sits in.
      const signed = foundInFirst ? delta : -delta;
      this.moveSplit(node, node.ratio + signed, totalCols, totalRows);
    }
  }

  /**
   * Set an absolute target size for one pane by adjusting the ratio of its
   * deepest same-direction ancestor split (per dimension). The pane's extent
   * equals its branch extent at that split (no same-direction split lies
   * below it on the path), so the ratio maps directly.
   */
  setPaneSize(blockId: string, cols: number, rows: number, totalCols: number, totalRows: number): void {
    this.setPaneExtent(blockId, 'h', cols, totalCols, totalRows);
    this.setPaneExtent(blockId, 'v', rows, totalCols, totalRows);
  }

  private setPaneExtent(
    blockId: string,
    dir: 'h' | 'v',
    desired: number,
    totalCols: number,
    totalRows: number,
  ): void {
    if (!this.root) return;
    let found: { node: SplitNode; extent: number; inFirst: boolean } | null = null;
    const walk = (n: LayoutNode, rect: PaneRect): boolean => {
      if (n.type === 'leaf') return n.blockId === blockId;
      const usable = (n.dir === 'h' ? rect.width : rect.height) - 1;
      const a = Math.max(1, Math.round(usable * n.ratio));
      const b = Math.max(1, usable - a);
      const rectA: PaneRect =
        n.dir === 'h'
          ? { ...rect, width: a }
          : { ...rect, height: a };
      const rectB: PaneRect =
        n.dir === 'h'
          ? { x: rect.x + a + 1, y: rect.y, width: b, height: rect.height }
          : { x: rect.x, y: rect.y + a + 1, width: rect.width, height: b };
      const inA = walk(n.a, rectA);
      const inB = inA ? false : walk(n.b, rectB);
      if ((inA || inB) && n.dir === dir) {
        // Deeper matches were already recorded (post-order); keep the first
        // (deepest) one only.
        if (!found) {
          found = { node: n, extent: usable, inFirst: inA };
        }
      }
      return inA || inB;
    };
    walk(this.root, { x: 0, y: 0, width: totalCols, height: totalRows });
    if (!found || (found as { extent: number }).extent <= 0) return;
    const f = found as { node: SplitNode; extent: number; inFirst: boolean };
    const share = desired / f.extent;
    const ratio = f.inFirst ? share : 1 - share;
    this.moveSplit(f.node, ratio, totalCols, totalRows);
  }

  /**
   * Take `node` to `ratio`, or as far toward it as leaves every pane under it
   * `MIN_PANE_CELLS` along the split, as a dragged divider does. A pane already
   * under that is held where it is rather than grown to it.
   */
  private moveSplit(node: SplitNode, ratio: number, totalCols: number, totalRows: number): void {
    const min = node.dir === 'h' ? MIN_PANE_CELLS.cols : MIN_PANE_CELLS.rows;
    const extent = (r: PaneRect | undefined) => (r ? (node.dir === 'h' ? r.width : r.height) : 0);
    const leaves: string[] = [];
    const collect = (n: LayoutNode): void => {
      if (n.type === 'leaf') leaves.push(n.blockId);
      else {
        collect(n.a);
        collect(n.b);
      }
    };
    collect(node);
    const from = node.ratio;
    const before = this.computeRects(totalCols, totalRows, { ignoreZoom: true });
    const keeps = (r: number): boolean => {
      node.ratio = r;
      const after = this.computeRects(totalCols, totalRows, { ignoreZoom: true });
      return leaves.every((id) => {
        const size = extent(after.get(id));
        return size >= min || size >= extent(before.get(id));
      });
    };
    const to = clampSplitShare(ratio);
    if (keeps(to)) return;
    // The panes only shrink further along the way, so the last ratio that
    // keeps them is found by halving.
    let ok = from;
    let bad = to;
    for (let i = 0; i < 24; i++) {
      const mid = (ok + bad) / 2;
      if (keeps(mid)) ok = mid;
      else bad = mid;
    }
    // Found that way the ratio sits on the edge of a rounding, so it is taken
    // again from the cells it gives the first side.
    const first = (r: number) => {
      node.ratio = r;
      const rects = this.computeRects(totalCols, totalRows, { ignoreZoom: true });
      const span = (n: LayoutNode): [number, number] => {
        if (n.type === 'leaf') {
          const rect = rects.get(n.blockId);
          const start = rect ? (node.dir === 'h' ? rect.x : rect.y) : 0;
          return [start, start + extent(rect)];
        }
        const [a0, a1] = span(n.a);
        const [b0, b1] = span(n.b);
        return [Math.min(a0, b0), Math.max(a1, b1)];
      };
      const [a0, a1] = span(node.a);
      const [, b1] = span(node.b);
      return { cells: a1 - a0, usable: b1 - a0 - 1 };
    };
    const held = first(from);
    const settled = first(ok);
    node.ratio = settled.cells === held.cells || settled.usable <= 0 ? from : settled.cells / settled.usable;
  }

  /**
   * Set the ratio of the lowest common ancestor split of two panes — the one
   * split whose divider separates paneA's subtree from paneB's, i.e. exactly
   * the divider the user dragged. setPaneSize cannot express this: it reaches
   * a pane's *deepest* same-direction ancestor, so the outer divider of
   * nested same-direction splits (h[h[A,B],C]) is unaddressable per-pane.
   * `ratio` is paneA's side's share. Returns false (no-op) when the panes
   * don't meet at a split of the expected direction.
   */
  setSplitRatio(paneA: string, paneB: string, dir: 'h' | 'v', ratio: number): boolean {
    if (!this.root || !Number.isFinite(ratio)) return false;
    const contains = (n: LayoutNode, id: string): boolean => {
      if (n.type === 'leaf') return n.blockId === id;
      return contains(n.a, id) || contains(n.b, id);
    };
    let target: SplitNode | null = null;
    let aInFirst = true;
    const walk = (n: LayoutNode): void => {
      if (n.type !== 'split') return;
      const firstHasA = contains(n.a, paneA);
      const firstHasB = contains(n.a, paneB);
      if (firstHasA && firstHasB) {
        walk(n.a);
        return;
      }
      if (!firstHasA && !firstHasB) {
        walk(n.b);
        return;
      }
      const secondHasA = contains(n.b, paneA);
      const secondHasB = contains(n.b, paneB);
      if ((firstHasA && secondHasB) || (firstHasB && secondHasA)) {
        target = n;
        aInFirst = firstHasA;
      }
    };
    walk(this.root);
    if (!target) return false;
    const split = target as SplitNode;
    if (split.dir !== dir) return false;
    const share = aInFirst ? ratio : 1 - ratio;
    split.ratio = clampSplitShare(share);
    return true;
  }

  /** Reset every split of the given orientation to an even ratio. */
  equalize(direction: 'horizontal' | 'vertical'): void {
    const dir: 'h' | 'v' = direction === 'horizontal' ? 'h' : 'v';
    const walk = (n: LayoutNode): void => {
      if (n.type !== 'split') return;
      if (n.dir === dir) n.ratio = 0.5;
      walk(n.a);
      walk(n.b);
    };
    if (this.root) walk(this.root);
  }

  /**
   * Compute integer cell rects for every pane at the given client size,
   * tmux convention: children partition the parent with a 1-cell separator.
   * A zoomed pane occupies the full client area — unless `ignoreZoom` is set,
   * in which case the full split geometry is returned regardless of zoom
   * (used to render the wire layout tree, which always carries every pane).
   */
  computeRects(cols: number, rows: number, opts?: { ignoreZoom?: boolean }): Map<string, PaneRect> {
    const rects = new Map<string, PaneRect>();
    if (!opts?.ignoreZoom && this.zoomedPane && this.has(this.zoomedPane)) {
      rects.set(this.zoomedPane, { x: 0, y: 0, width: cols, height: rows });
      return rects;
    }
    const assign = (n: LayoutNode, rect: PaneRect): void => {
      if (n.type === 'leaf') {
        rects.set(n.blockId, rect);
        return;
      }
      if (n.dir === 'h') {
        const usable = rect.width - 1; // 1-col separator
        const wa = Math.max(1, Math.round(usable * n.ratio));
        const wb = Math.max(1, usable - wa);
        assign(n.a, { x: rect.x, y: rect.y, width: wa, height: rect.height });
        assign(n.b, { x: rect.x + wa + 1, y: rect.y, width: wb, height: rect.height });
      } else {
        const usable = rect.height - 1; // 1-row separator
        const ha = Math.max(1, Math.round(usable * n.ratio));
        const hb = Math.max(1, usable - ha);
        assign(n.a, { x: rect.x, y: rect.y, width: rect.width, height: ha });
        assign(n.b, { x: rect.x, y: rect.y + ha + 1, width: rect.width, height: hb });
      }
    };
    if (this.root) assign(this.root, { x: 0, y: 0, width: cols, height: rows });
    return rects;
  }

  /**
   * Render the tree as a TmuxLayoutNode for the frontend.
   *
   * Always the FULL split tree — a zoomed pane is NOT collapsed to a single
   * leaf here. Zoom travels separately (see `zoomed` / the layout message's
   * `zoomedPaneId`) so the client keeps the whole pane list and decides how to
   * present zoom itself. Collapsing here is what made a zoomed multi-pane
   * session indistinguishable from a genuine single-pane one on reconnect.
   */
  toTmuxLayout(cols: number, rows: number, cover?: PaneCover): TmuxLayoutNode | null {
    if (!this.root) return null;
    const rects = this.computeRects(cols, rows, { ignoreZoom: true });
    // A zoomed pane's PTY is the whole window, not its split rect.
    const zoomed = this.zoomedPane && this.has(this.zoomedPane) ? this.zoomedPane : null;
    const window: PaneRect = { x: 0, y: 0, width: cols, height: rows };
    const convert = (n: LayoutNode, rect: PaneRect): TmuxLayoutNode => {
      if (n.type === 'leaf') {
        const r = rects.get(n.blockId) ?? rect;
        const fit = coverFit(n.blockId === zoomed ? window : r, cols, rows, cover);
        return {
          type: 'leaf',
          width: r.width,
          height: r.height,
          x: r.x,
          y: r.y,
          blockId: paneWireId(n.blockId),
          ...(fit ? { fit } : {}),
        };
      }
      const childRect = (child: LayoutNode): PaneRect => boundingRect(child, rects) ?? rect;
      return {
        type: n.dir === 'h' ? 'horizontal' : 'vertical',
        width: rect.width,
        height: rect.height,
        x: rect.x,
        y: rect.y,
        share: n.ratio,
        children: [convert(n.a, childRect(n.a)), convert(n.b, childRect(n.b))],
      };
    };
    return convert(this.root, { x: 0, y: 0, width: cols, height: rows });
  }
}

/** Each pane's PTY size: its rect (the whole window when zoomed), or what `cover` leaves of it. */
export function ptySizes(
  tree: PaneLayoutTree,
  cols: number,
  rows: number,
  cover?: PaneCover,
): Map<string, { cols: number; rows: number }> {
  const sizes = new Map<string, { cols: number; rows: number }>();
  for (const [blockId, rect] of tree.computeRects(cols, rows)) {
    const fit = coverFit(rect, cols, rows, cover);
    sizes.set(blockId, fit ? { cols: fit.cols, rows: fit.rows } : { cols: rect.width, rows: rect.height });
  }
  return sizes;
}

/**
 * The leaf id as it travels on the wire.
 *
 * A tmux-style id whose token is not a number (`%A`, or any id that is not
 * `%N` at all) has no number to carry and goes as the whole string instead —
 * `Number.parseInt('A')` is NaN, which JSON turns into null and the client
 * read as pane `%0`. A numeric token still goes as a number so an older
 * client on the other end of a peer connection, which only knows how to build
 * `%${blockId}`, keeps rendering the panes it always could.
 */
function paneWireId(tmuxPaneId: string): number | string {
  const token = tmuxPaneId.slice(1);
  return /^\d+$/.test(token) ? Number.parseInt(token, 10) : tmuxPaneId;
}

function boundingRect(n: LayoutNode, rects: Map<string, PaneRect>): PaneRect | null {
  if (n.type === 'leaf') return rects.get(n.blockId) ?? null;
  const a = boundingRect(n.a, rects);
  const b = boundingRect(n.b, rects);
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}
