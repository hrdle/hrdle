import { describe, expect, test } from 'bun:test';
import { paneIdFromLayout } from '../../../../shared/types';
import type { ExportedLayoutNode } from '../backend/transport-types';
import { coverFit, coverLayout } from '../../../../shared/pane-cover';
import { MIN_PANE_CELLS } from '../../../../shared/split-share';
import { exportedLayoutToNode, type LayoutNode, PaneLayoutTree, ptySizes } from '../pane-layout';

/** `w1:p3` to `%3`, the pane id the split tree is keyed by in these fixtures. */
function paneIdOf(ref: string): string | null {
  const m = ref.match(/:p([0-9A-Za-z]+)$/);
  return m ? `%${m[1]}` : null;
}

function twoPane(): PaneLayoutTree {
  const t = new PaneLayoutTree();
  t.setInitialPanes(['%1']);
  t.split('%1', 'h', '%2');
  return t;
}

describe('PaneLayoutTree.setPaneSize', () => {
  test('sets absolute width via ancestor split ratio', () => {
    const t = twoPane();
    t.setPaneSize('%1', 120, 40, 160, 40);
    const rects = t.computeRects(160, 40);
    expect(rects.get('%1')?.width).toBeCloseTo(120, -1); // within rounding
    expect((rects.get('%1')?.width ?? 0) + (rects.get('%2')?.width ?? 0) + 1).toBe(160);
  });

  test('resize survives a subsequent recompute (single source of truth)', () => {
    const t = twoPane();
    t.setPaneSize('%2', 40, 40, 160, 40);
    // Simulate a later applyLayout pass at the same client size
    const again = t.computeRects(160, 40);
    expect(again.get('%2')?.width).toBeCloseTo(40, -1);
  });

  test('second pane resize adjusts the shared split consistently', () => {
    const t = twoPane();
    t.setPaneSize('%2', 100, 40, 160, 40);
    const rects = t.computeRects(160, 40);
    expect(rects.get('%2')?.width).toBeCloseTo(100, -1);
    expect(rects.get('%1')?.width).toBeCloseTo(59, -1);
  });

  test('vertical dimension uses v-split ancestor', () => {
    const t = new PaneLayoutTree();
    t.setInitialPanes(['%1']);
    t.split('%1', 'v', '%2');
    t.setPaneSize('%1', 160, 30, 160, 40);
    const rects = t.computeRects(160, 40);
    expect(rects.get('%1')?.height).toBeCloseTo(30, -1);
  });

  test('nested split: resizing inner pane keeps outer split intact', () => {
    const t = new PaneLayoutTree();
    t.setInitialPanes(['%1']);
    t.split('%1', 'h', '%2'); // [%1 | %2]
    t.split('%2', 'v', '%3'); // right column: %2 over %3
    t.setPaneSize('%3', 79, 10, 160, 40);
    const rects = t.computeRects(160, 40);
    expect(rects.get('%3')?.height).toBeCloseTo(10, -1);
    // outer h-split untouched: right column still ~half width
    expect(rects.get('%3')?.width).toBeCloseTo(79, -1);
    expect(rects.get('%1')?.width).toBeCloseTo(80, -1);
  });

  test('the other pane keeps the columns a divider would leave it', () => {
    const t = twoPane();
    t.setPaneSize('%1', 1000, 40, 160, 40);
    const rects = t.computeRects(160, 40);
    expect(rects.get('%2')?.width).toBe(MIN_PANE_CELLS.cols);
  });
});

describe('moving a divider by keyboard stops where a drag does', () => {
  const small = () => {
    const t = new PaneLayoutTree();
    t.setInitialPanes(['%1']);
    t.split('%1', 'v', '%2');
    t.setSplitRatio('%1', '%2', 'v', 62 / 65);
    return t;
  };
  const rows = (t: PaneLayoutTree) => [...t.computeRects(98, 66).values()].map((r) => r.height);

  test('shrinking it leaves it as it is', () => {
    const t = small();
    expect(rows(t)).toEqual([62, 3]);
    t.adjust('%2', 'U', 2, 98, 66);
    expect(rows(t)).toEqual([62, 3]);
    t.setPaneSize('%2', 98, 1, 98, 66);
    expect(rows(t)).toEqual([62, 3]);
  });

  test('growing it takes the step asked for', () => {
    const t = small();
    t.adjust('%2', 'D', 2, 98, 66);
    expect(rows(t)).toEqual([60, 5]);
  });

  test('shrinking a pane takes it down to the rows a drag would, not further', () => {
    const t = small();
    t.setSplitRatio('%1', '%2', 'v', 0.85);
    t.adjust('%2', 'U', 20, 98, 66);
    expect(rows(t)).toEqual([62, MIN_PANE_CELLS.rows]);
    t.adjust('%1', 'U', 80, 98, 66);
    expect(rows(t)).toEqual([MIN_PANE_CELLS.rows, 62]);
  });

  test('a pane stored under the stop is held there and can grow', () => {
    const t = small();
    t.setSplitRatio('%1', '%2', 'v', 63 / 65);
    expect(rows(t)).toEqual([63, 2]);
    t.adjust('%2', 'U', 2, 98, 66);
    expect(rows(t)).toEqual([63, 2]);
    t.adjust('%2', 'D', 2, 98, 66);
    expect(rows(t)).toEqual([61, 4]);
  });

  test('every pane on the shrinking side keeps its rows, not only the one beside the divider', () => {
    const t = new PaneLayoutTree();
    t.setInitialPanes(['%1']);
    t.split('%1', 'v', '%2');
    t.split('%2', 'v', '%3');
    t.adjust('%1', 'D', 80, 98, 66);
    const [, two, three] = rows(t);
    expect(Math.min(two, three)).toBe(MIN_PANE_CELLS.rows);
  });
});

describe('exportedLayoutToNode', () => {
  test('a single pane becomes a single leaf', () => {
    const node: ExportedLayoutNode = { type: 'pane', pane_id: 'w1:p1' };
    expect(exportedLayoutToNode(node, paneIdOf)).toEqual({ type: 'leaf', blockId: '%1' });
  });

  test('right split maps to h, down split maps to v; first/second become a/b', () => {
    const right: ExportedLayoutNode = {
      type: 'split',
      direction: 'right',
      ratio: 0.5,
      first: { type: 'pane', pane_id: 'w1:p1' },
      second: { type: 'pane', pane_id: 'w1:p2' },
    };
    expect(exportedLayoutToNode(right, paneIdOf)).toEqual({
      type: 'split',
      dir: 'h',
      ratio: 0.5,
      a: { type: 'leaf', blockId: '%1' },
      b: { type: 'leaf', blockId: '%2' },
    });

    const down: ExportedLayoutNode = { ...right, direction: 'down' };
    expect(exportedLayoutToNode(down, paneIdOf)).toMatchObject({ dir: 'v' });
  });

  test('reconstructs the nested tree herdr actually exports', () => {
    // The exact shape observed from a live `layout.export`: split right {p1,
    // split down {p2, p3}} — p1 on the left, p2 over p3 on the right.
    const exported: ExportedLayoutNode = {
      type: 'split',
      direction: 'right',
      ratio: 0.5,
      first: { type: 'pane', pane_id: 'w10:p1' },
      second: {
        type: 'split',
        direction: 'down',
        ratio: 0.5,
        first: { type: 'pane', pane_id: 'w10:p2' },
        second: { type: 'pane', pane_id: 'w10:p3' },
      },
    };
    const root = exportedLayoutToNode(exported, paneIdOf);
    expect(root).not.toBeNull();

    const t = new PaneLayoutTree();
    // biome-ignore lint/style/noNonNullAssertion: asserted non-null above
    t.setInitialTree(root!);
    expect(t.blockIds().sort()).toEqual(['%1', '%2', '%3']);

    const rects = t.computeRects(160, 40);
    // %1 is the whole left half; %2/%3 stack in the right half.
    expect(rects.get('%1')?.height).toBe(40);
    expect(rects.get('%2')?.x).toBe(rects.get('%3')?.x); // same column
    expect((rects.get('%2')?.height ?? 0) + (rects.get('%3')?.height ?? 0)).toBeLessThan(40);
  });

  test('an unmappable pane id anywhere collapses the whole tree to null', () => {
    const bad: ExportedLayoutNode = {
      type: 'split',
      direction: 'right',
      ratio: 0.5,
      first: { type: 'pane', pane_id: 'w1:p1' },
      second: { type: 'pane', pane_id: 'not-a-herdr-id' },
    };
    expect(exportedLayoutToNode(bad, paneIdOf)).toBeNull();
  });

  test('ratio is clamped into the tree\'s valid range', () => {
    const hi: ExportedLayoutNode = {
      type: 'split',
      direction: 'right',
      ratio: 0.999,
      first: { type: 'pane', pane_id: 'w1:p1' },
      second: { type: 'pane', pane_id: 'w1:p2' },
    };
    const lo: ExportedLayoutNode = { ...hi, ratio: 0.001 };
    expect((exportedLayoutToNode(hi, paneIdOf) as { ratio: number }).ratio).toBeCloseTo(0.99);
    expect((exportedLayoutToNode(lo, paneIdOf) as { ratio: number }).ratio).toBeCloseTo(0.01);
  });
});

describe('PaneLayoutTree.setSplitRatio', () => {
	test('sets the ratio of a simple two-pane split', () => {
		const t = twoPane(); // h[%1, %2]
		expect(t.setSplitRatio('%1', '%2', 'h', 0.25)).toBe(true);
		const rects = t.computeRects(161, 40); // usable 160
		expect(rects.get('%1')?.width).toBeCloseTo(40, -1);
	});

	test('reversed pane order inverts the share', () => {
		const t = twoPane();
		expect(t.setSplitRatio('%2', '%1', 'h', 0.25)).toBe(true);
		// %2's side gets 25% → %1 gets 75%
		const rects = t.computeRects(161, 40);
		expect(rects.get('%1')?.width).toBeCloseTo(120, -1);
	});

	test('nested same-direction splits: outer divider is addressable', () => {
		// h[h[%1,%3], %2] — the exact shape setPaneSize cannot reach: every
		// pane's deepest h-ancestor is the inner split.
		const t = new PaneLayoutTree();
		t.setInitialPanes(['%1']);
		t.split('%1', 'h', '%2');
		t.split('%1', 'h', '%3');
		expect(t.setSplitRatio('%3', '%2', 'h', 0.75)).toBe(true);
		const rects = t.computeRects(161, 40);
		// Outer first side (containing %1+%3) gets ~75% of usable 160 = ~120.
		const leftSide = (rects.get('%1')?.width ?? 0) + (rects.get('%3')?.width ?? 0) + 1;
		expect(leftSide).toBeCloseTo(120, -1);
		// Inner split untouched: %1 and %3 still share their side evenly.
		expect(Math.abs((rects.get('%1')?.width ?? 0) - (rects.get('%3')?.width ?? 0))).toBeLessThanOrEqual(1);
	});

	test('2x2 grid: root ratio changes, column-internal splits untouched', () => {
		// h[v[%1,%3], v[%2,%4]]
		const t = new PaneLayoutTree();
		t.setInitialPanes(['%1']);
		t.split('%1', 'h', '%2');
		t.split('%1', 'v', '%3');
		t.split('%2', 'v', '%4');
		expect(t.setSplitRatio('%1', '%2', 'h', 0.25)).toBe(true);
		const rects = t.computeRects(161, 41);
		expect(rects.get('%1')?.width).toBeCloseTo(40, -1);
		expect(rects.get('%3')?.width).toBeCloseTo(40, -1);
		// Vertical splits keep their even share.
		expect(Math.abs((rects.get('%1')?.height ?? 0) - (rects.get('%3')?.height ?? 0))).toBeLessThanOrEqual(1);
	});

	test('direction mismatch is rejected without modifying the tree', () => {
		const t = twoPane(); // h split
		expect(t.setSplitRatio('%1', '%2', 'v', 0.25)).toBe(false);
		const rects = t.computeRects(161, 40);
		expect(rects.get('%1')?.width).toBeCloseTo(80, -1); // still ~50%
	});

	test('unknown pane is rejected', () => {
		const t = twoPane();
		expect(t.setSplitRatio('%1', '%9', 'h', 0.25)).toBe(false);
	});

	test('ratio is clamped to the valid range', () => {
		const t = twoPane();
		expect(t.setSplitRatio('%1', '%2', 'h', 0.0001)).toBe(true);
		expect(t.computeRects(161, 40).get('%1')?.width).toBe(2);
	});

	test('a side can be as small as a divider is dragged to leave it', () => {
		const t = twoPane();
		expect(t.setSplitRatio('%1', '%2', 'h', 10 / 160)).toBe(true);
		expect(t.computeRects(161, 40).get('%1')?.width).toBe(10);
	});
});

describe('PaneLayoutTree.split duplicate guard', () => {
  test('splitting with an id already in the tree does not create a duplicate leaf', () => {
    const t = twoPane();
    // Simulate reconcile having already added %3 before the split RPC returns
    t.addUnknown('%3');
    t.split('%1', 'h', '%3');
    const ids = t.blockIds();
    expect(ids.filter((id) => id === '%3').length).toBe(1);
  });
});

/**
 * A leaf's id has to survive the trip to the client, and herdr's pane tokens
 * are base36 — `Number.parseInt('A')` is NaN, JSON turns that into null, and
 * the client read the pane back as `%0`. Numbers still travel as numbers so a
 * peer running an older frontend keeps rendering the panes it always could.
 */
describe('toTmuxLayout leaf ids', () => {
  test('a numeric pane travels as a number', () => {
    const layout = twoPane().toTmuxLayout(160, 40);
    expect(layout?.children?.map((c) => c.blockId)).toEqual([1, 2]);
  });

  test('a base36 pane travels as its whole %N string', () => {
    const t = new PaneLayoutTree();
    t.setInitialPanes(['%9']);
    t.split('%9', 'h', '%A');
    const layout = t.toTmuxLayout(160, 40);
    expect(layout?.children?.map((c) => c.blockId)).toEqual([9, '%A']);
    expect(paneIdFromLayout(layout?.children?.[1].blockId)).toBe('%A');
  });
});

/**
 * Zoom is metadata, never a structural collapse. `toTmuxLayout` must keep the
 * full split tree even while a pane is zoomed — that is what makes a zoomed
 * multi-pane session distinguishable from a genuine single-pane one on the
 * wire, so the client can still render every pane (mobile tab bar) and decide
 * how to present zoom itself. Regressing this reintroduces the "tab bar
 * disappears on reload" bug.
 */
describe('PaneLayoutTree zoom', () => {
  test('toTmuxLayout keeps the full tree while zoomed', () => {
    const t = twoPane();
    t.setZoom('%1');
    const layout = t.toTmuxLayout(160, 40);
    expect(layout?.type).not.toBe('leaf'); // still a split, not a lone leaf
    expect(layout?.children?.length).toBe(2);
  });

  test('zoomed getter reflects setZoom / toggleZoom', () => {
    const t = twoPane();
    expect(t.zoomed).toBeNull();
    t.setZoom('%2');
    expect(t.zoomed).toBe('%2');
    t.setZoom(null);
    expect(t.zoomed).toBeNull();
    t.toggleZoom('%1');
    expect(t.zoomed).toBe('%1');
    t.toggleZoom('%1'); // toggling the same pane clears it
    expect(t.zoomed).toBeNull();
  });

  test('setZoom is idempotent (unlike toggle)', () => {
    const t = twoPane();
    t.setZoom('%1');
    t.setZoom('%1');
    expect(t.zoomed).toBe('%1'); // still zoomed, not toggled off
  });

  test('computeRects: zoomed pane fills the client for PTY sizing', () => {
    const t = twoPane();
    t.setZoom('%1');
    const rects = t.computeRects(160, 40);
    // Only the zoomed pane, at full size — this drives its PTY resize.
    expect(rects.size).toBe(1);
    expect(rects.get('%1')).toEqual({ x: 0, y: 0, width: 160, height: 40 });
  });

  test('computeRects(ignoreZoom): full split geometry regardless of zoom', () => {
    const t = twoPane();
    t.setZoom('%1');
    const rects = t.computeRects(161, 40, { ignoreZoom: true });
    expect(rects.size).toBe(2);
    expect(rects.get('%1')?.width).toBeCloseTo(80, -1);
    expect(rects.get('%2')?.width).toBeCloseTo(80, -1);
  });

  test('removing the zoomed pane clears zoom', () => {
    const t = twoPane();
    t.setZoom('%2');
    t.remove('%2');
    expect(t.zoomed).toBeNull();
  });
});

describe('PaneLayoutTree.adopt', () => {
  const leaf = (blockId: string): LayoutNode => ({ type: 'leaf', blockId });
  const node = (splitId: string, dir: 'h' | 'v', ratio: number, a: LayoutNode, b: LayoutNode): LayoutNode => ({
    type: 'split',
    dir,
    ratio,
    a,
    b,
    splitId,
    backendRatio: ratio,
  });
  const treeOf = (root: LayoutNode): PaneLayoutTree => {
    const tree = new PaneLayoutTree();
    tree.setInitialTree(root);
    return tree;
  };

  test('two panes that traded places in Rex trade places here', () => {
    const tree = treeOf(node('s1', 'h', 0.5, leaf('a'), leaf('b')));
    expect(tree.adopt(node('s1', 'h', 0.5, leaf('b'), leaf('a')))).toBe(true);
    expect(tree.blockIds()).toEqual(['b', 'a']);
  });

  test('a divider dragged here stays when only Rex is read again', () => {
    const tree = treeOf(node('s1', 'h', 0.5, leaf('a'), leaf('b')));
    tree.setSplitRatio('a', 'b', 'h', 0.7);
    const dragged = tree.ratioAround('a');
    expect(tree.adopt(node('s1', 'h', 0.5, leaf('a'), leaf('b')))).toBe(false);
    expect(tree.ratioAround('a')).toBe(dragged);
  });

  test('a divider dragged in Rex is taken', () => {
    const tree = treeOf(node('s1', 'h', 0.5, leaf('a'), leaf('b')));
    expect(tree.adopt(node('s1', 'h', 0.25, leaf('a'), leaf('b')))).toBe(true);
    expect(tree.ratioAround('a')).toBe(0.25);
  });

  test('splits that stayed keep their ratio when a pane moves within them', () => {
    const tree = treeOf(node('s1', 'h', 0.5, leaf('a'), node('s2', 'v', 0.5, leaf('b'), leaf('c'))));
    tree.setSplitRatio('a', 'b', 'h', 0.7);
    const outer = tree.ratioAround('a');
    tree.adopt(node('s3', 'v', 0.4, node('s1', 'h', 0.5, leaf('a'), leaf('b')), leaf('c')));
    expect(tree.ratioAround('a')).toBe(outer);
    expect(tree.ratioAround('c')).toBe(0.4);
  });

  test('a split made here and read back for the first time keeps its ratio', () => {
    const tree = treeOf({ type: 'split', dir: 'h', ratio: 0.7, a: leaf('a'), b: leaf('b') });
    expect(tree.adopt(node('s1', 'h', 0.5, leaf('a'), leaf('b')))).toBe(false);
    expect(tree.ratioAround('b')).toBe(0.7);
  });

  test('zoom outlives a rearrangement, and ends with its pane', () => {
    const tree = treeOf(node('s1', 'h', 0.5, leaf('a'), leaf('b')));
    tree.setZoom('a');
    tree.adopt(node('s1', 'h', 0.5, leaf('b'), leaf('a')));
    expect(tree.zoomed).toBe('a');
    tree.adopt(leaf('b'));
    expect(tree.zoomed).toBeNull();
  });
});

describe('cover', () => {
  // 160 wide: the left pane is columns 0-79, the separator 80, the right 81-159.
  const bottomRight = { edge: 'bottom' as const, rows: 17, col0: 80, col1: 160 };

  test('at the bottom right: the right pane keeps what is above it, the left pane is clear', () => {
    const layout = twoPane().toTmuxLayout(160, 40, bottomRight);
    const [left, right] = layout?.children ?? [];
    expect(left?.fit).toBeUndefined();
    expect(right?.fit).toEqual({ side: 'top', cols: 79, rows: 23 });
    expect(right?.height).toBe(40);
  });

  test('a narrower cover leaves the pane its widest rectangle, beside it when that is bigger', () => {
    const narrow = { edge: 'bottom' as const, rows: 30, col0: 130, col1: 160 };
    expect(ptySizes(twoPane(), 160, 40, narrow).get('%2')).toEqual({ cols: 49, rows: 40 });
    expect(twoPane().toTmuxLayout(160, 40, narrow)?.children?.[1]?.fit?.side).toBe('left');
  });

  test('across the middle at the bottom: both panes keep what is above it', () => {
    const middle = { edge: 'bottom' as const, rows: 17, col0: 40, col1: 120 };
    const sizes = ptySizes(twoPane(), 160, 40, middle);
    expect(sizes.get('%1')).toEqual({ cols: 80, rows: 23 });
    expect(sizes.get('%2')).toEqual({ cols: 79, rows: 23 });
  });

  test('at the top: a pane keeps what is below it', () => {
    const top = { edge: 'top' as const, rows: 17, col0: 80, col1: 160 };
    expect(twoPane().toTmuxLayout(160, 40, top)?.children?.[1]?.fit).toEqual({ side: 'bottom', cols: 79, rows: 23 });
  });

  test('a pane above the cover is not touched, and the ratio does not move', () => {
    const t = twoPane();
    t.split('%2', 'v', '%3');
    const plain = t.toTmuxLayout(160, 41);
    const fit = t.toTmuxLayout(160, 41, bottomRight);
    const right = (n: typeof fit) => n?.children?.[1]?.children ?? [];
    expect(right(fit).map((c) => c.height)).toEqual(right(plain).map((c) => c.height));
    expect(right(fit)[0]?.fit).toBeUndefined();
    expect(right(fit)[1]?.fit?.side).toBe('top');
  });

  test('a zoomed pane is the whole window, so the cover reaches it whichever side it came from', () => {
    const t = twoPane();
    t.toggleZoom('%1');
    expect(t.toTmuxLayout(160, 40, bottomRight)?.children?.[0]?.fit).toEqual({ side: 'top', cols: 160, rows: 23 });
    expect(ptySizes(t, 160, 40, bottomRight)).toEqual(new Map([['%1', { cols: 160, rows: 23 }]]));
  });

  test('applies to panes the client has not measured: a new split, a closed neighbour', () => {
    const t = twoPane();
    t.split('%2', 'h', '%3');
    expect(ptySizes(t, 160, 40, bottomRight).get('%3')?.rows).toBe(23);
    t.remove('%2');
    t.remove('%3');
    expect(ptySizes(t, 160, 40, bottomRight)).toEqual(new Map([['%1', { cols: 160, rows: 23 }]]));
  });

  test('without one, every pane is its rect', () => {
    expect(ptySizes(twoPane(), 160, 40)).toEqual(
      new Map([
        ['%1', { cols: 80, rows: 40 }],
        ['%2', { cols: 79, rows: 40 }],
      ]),
    );
  });

  test('a usable part wins over a larger one too short to read', () => {
    // Above the keyboard: 120 x 4. Left of it: 40 x 19, smaller but usable.
    const rect = { x: 80, y: 20, width: 120, height: 19 };
    const cover = { edge: 'bottom' as const, rows: 15, col0: 120, col1: 200 };
    expect(coverFit(rect, 200, 39, cover)).toEqual({ side: 'left', cols: 40, rows: 19 });
  });

  describe('over the panes or beside them', () => {
    const left = { x: 0, y: 0, width: 78, height: 39 };
    const upper = { x: 79, y: 0, width: 78, height: 19 };
    const lower = (y: number) => ({ x: 79, y, width: 78, height: 39 - y });
    const cover = { edge: 'bottom' as const, rows: 15, col0: 94, col1: 157 };

    test('over them while every pane it reaches keeps a usable part', () => {
      expect(coverLayout([left, upper, lower(14)], 157, 39, cover)).toEqual({
        cols: 157,
        rows: 39,
        cover,
        declined: false,
      });
    });

    test('beside them, the window its rows shorter, when one would not', () => {
      // The lower pane keeps 4 rows above it and 15 columns beside it.
      expect(coverLayout([left, upper, lower(20)], 157, 39, cover)).toEqual({
        cols: 157,
        rows: 24,
        declined: true,
      });
    });

    test('coming back over them takes a cell more on every side than staying', () => {
      // 5 rows above the keyboard: enough to stay over them, not to come back.
      expect(coverLayout([left, upper, lower(19)], 157, 39, cover).declined).toBe(false);
      expect(coverLayout([left, upper, lower(19)], 157, 39, cover, true).declined).toBe(true);
      expect(coverLayout([left, upper, lower(18)], 157, 39, cover, true)).toEqual({
        cols: 157,
        rows: 39,
        cover,
        declined: false,
      });
    });

    test('the rows it takes over them are its own, apart from the ones it takes beside them', () => {
      const two = { ...cover, rows: 15, over: 13 };
      // Row 26 is the first under it: 26 - 21 = 5 rows, where 15 would leave 3.
      expect(coverFit(lower(21), 157, 39, two)).toEqual({ side: 'top', cols: 78, rows: 5 });
      expect(coverFit(lower(21), 157, 39, { ...two, edge: 'top' })).toBeNull();
      expect(coverLayout([left, upper, lower(21)], 157, 39, two)).toEqual({ cols: 157, rows: 39, cover: two, declined: false });
      expect(coverLayout([left, upper, lower(21)], 157, 39, two, true)).toEqual({ cols: 157, rows: 24, declined: true });
      expect(coverLayout([left, upper, lower(20)], 157, 39, two, true).declined).toBe(false);
    });

    test('no cover is laid out as it is', () => {
      expect(coverLayout([left], 157, 39, undefined)).toEqual({ cols: 157, rows: 39, declined: false });
    });
  });

  test('a pane it covers whole keeps its rect rather than a row', () => {
    expect(coverFit({ x: 0, y: 0, width: 40, height: 10 }, 40, 10, { edge: 'bottom', rows: 10, col0: 0, col1: 40 })).toBeNull();
    const t = twoPane();
    t.split('%2', 'v', '%3');
    const low = { edge: 'bottom' as const, rows: 20, col0: 81, col1: 160 };
    expect(ptySizes(t, 160, 41, low).get('%3')).toEqual({ cols: 79, rows: 20 });
  });
});

