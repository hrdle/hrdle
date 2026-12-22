import { coverFit } from "../../../shared/pane-cover";
import { type PaneCover, type PaneFit, paneIdFromLayout, type TmuxLayoutNode } from "../../../shared/types";
import { type PaneNode } from "../components/PaneContainer";
import type { TerminalRef } from "../components/Terminal";
import type { PaneGrid } from "./pane-grid";

// First terminal (leaf) pane id under a node, in depth-first order.
export function firstLeafId(node: PaneNode): string | null {
	if (node.type === "terminal") return node.id;
	if (node.type === "split") {
		for (const child of node.children) {
			const id = firstLeafId(child);
			if (id) return id;
		}
	}
	return null;
}

// Compute the session's total window size from what each pane's box fits,
// following the wire layout's tmux-convention geometry: horizontal splits ->
// sum cols + 1-cell borders, vertical -> sum rows + borders. Measured rather than
// read off xterm, whose size is set by the server's layout; that size counts only
// for a pane that cannot be measured.
export function computeTotalSizeFromTree(
	root: PaneNode,
	terminalRefs: React.RefObject<Map<string, TerminalRef | null>>,
	gridOf: (id: string) => PaneGrid | null,
): { cols: number; rows: number } | null {
	return totalSizeFrom(root, (id) => {
		const grid = gridOf(id);
		if (!grid) return terminalRefs.current?.get(id)?.getSize?.() ?? null;
		const { box, cell } = grid;
		return { cols: (box.right - box.left) / cell.width, rows: (box.bottom - box.top) / cell.height };
	});
}

/**
 * The window the panes of `root` add up to, each `sizeOf` its id, in cells and
 * parts of one: the parts the panes are left with add up to cells the server can
 * give, and a sum of whole cells would change with where a divider stands.
 * Across a split the smaller side counts: every side is given the same length,
 * and the one with more panes in it has more strips to fit in.
 */
export function totalSizeFrom(
	root: PaneNode,
	sizeOf: (id: string) => { cols: number; rows: number } | null,
): { cols: number; rows: number } | null {
	const add = (node: PaneNode): { cols: number; rows: number } | null => {
		if (node.type === "terminal") return sizeOf(node.id);
		const sizes: { cols: number; rows: number }[] = [];
		for (const child of node.children) {
			const size = add(child);
			if (!size) return null;
			sizes.push(size);
		}
		const cols = sizes.map((s) => s.cols);
		const rows = sizes.map((s) => s.rows);
		const sum = (cells: number[]) => cells.reduce((total, c) => total + c, cells.length - 1);
		return node.direction === "horizontal"
			? { cols: sum(cols), rows: Math.min(...rows) }
			: { cols: Math.min(...cols), rows: sum(rows) };
	};
	const total = add(root);
	// A hair under a whole cell is a whole cell, as `fitCells` has it.
	return total && { cols: Math.floor(total.cols + 0.01), rows: Math.floor(total.rows + 0.01) };
}

// Per-pane render sizes to report as per-client demands. Sourced from each
// pane's proposed dimensions (what fits its container) — NOT the layout the
// server sent back — so demands can't lag or feed back into the server's
// sizing. Pass the zoom-aware root (the zoomed subtree when zoomed) so a zoomed
// pane reports its full-container size and hidden panes report nothing.
export function collectPaneDemands(
	root: PaneNode,
	terminalRefs: React.RefObject<Map<string, TerminalRef | null>>,
): Record<string, { cols: number; rows: number }> {
	const out: Record<string, { cols: number; rows: number }> = {};
	const walk = (n: PaneNode): void => {
		if (n.type === "terminal") {
			const ref = terminalRefs.current?.get(n.id);
			const size = ref?.getProposedSize?.() ?? ref?.getSize?.();
			if (size && size.cols > 0 && size.rows > 0) {
				out[n.id] = { cols: size.cols, rows: size.rows };
			}
			return;
		}
		if (n.type === "split") n.children.forEach(walk);
	};
	walk(root);
	return out;
}

/** What a layout's cover leaves each pane it reaches. */
export function extractPaneFits(node: TmuxLayoutNode): Map<string, PaneFit> {
	const fits = new Map<string, PaneFit>();
	const walk = (n: TmuxLayoutNode) => {
		if (n.type === "leaf" && n.blockId !== undefined && n.fit) {
			fits.set(paneIdFromLayout(n.blockId), n.fit);
		}
		n.children?.forEach(walk);
	};
	walk(node);
	return fits;
}

// Get all pane IDs in order (leaf nodes only)
export function getAllPaneIds(node: PaneNode): string[] {
	if (node.type === "split") {
		return node.children.flatMap(getAllPaneIds);
	}
	// terminal, sessions, dashboard, empty are all leaf nodes
	return [node.id];
}

// Update one pane's session key in the tree
export function updateSessionKey(
	root: PaneNode,
	blockId: string,
	sessionKey: string,
): PaneNode {
	if (root.id === blockId && root.type === "terminal") {
		return { ...root, sessionKey };
	}
	if (root.type === "split") {
		return {
			...root,
			children: root.children.map((c) => updateSessionKey(c, blockId, sessionKey)),
		};
	}
	return root;
}

// Update ALL terminal panes' session key (used for control mode session switching)
export function updateAllSessionKeys(root: PaneNode, sessionKey: string): PaneNode {
	if (root.type === "terminal") {
		return { ...root, sessionKey };
	}
	if (root.type === "split") {
		return {
			...root,
			children: root.children.map((c) => updateAllSessionKeys(c, sessionKey)),
		};
	}
	return root;
}

// Convert TmuxLayoutNode to PaneNode with session IDs.
// Split ids derive from the node's PATH in the tree, not its x/y position:
// a nested split starting at the same corner as its parent (e.g. the left
// column of a 2x2, or the inner-left split of 4 columns) would collide under
// position-based ids, and ratio updates addressed by id would then hit the
// ancestor instead of the dragged split.
export function tmuxLayoutToPaneNode(
	node: TmuxLayoutNode,
	sessionKey: string,
	path = "r",
): PaneNode {
	if (node.type === "leaf") {
		return {
			type: "terminal",
			sessionKey,
			id: paneIdFromLayout(node.blockId),
		};
	}

	const children = (node.children || []).map((c, i) =>
		tmuxLayoutToPaneNode(c, sessionKey, `${path}.${i}`),
	);
	const isHorizontal = node.type === "horizontal";
	const totalSize = (node.children || []).reduce(
		(sum, c) => sum + (isHorizontal ? c.width : c.height),
		0,
	);
	const ratio = (node.children || []).map((c) => {
		const size = isHorizontal ? c.width : c.height;
		return totalSize > 0
			? (size / totalSize) * 100
			: 100 / (node.children || []).length;
	});

	return {
		type: "split",
		direction: isHorizontal ? "horizontal" : "vertical",
		children,
		ratio,
		cells: isHorizontal ? node.width : node.height,
		...(node.share !== undefined && children.length === 2 ? { share: node.share } : {}),
		id: `split-${path}`,
	};
}

/**
 * `layout` as it will come back once the server has this client's size and
 * cover: each leaf scaled to a window of `cols` x `rows` and given the part
 * `cover` leaves it (a zoomed pane is the whole window). A guess, for the one
 * layout a session sends before it has heard from this client.
 */
export function refitLayout(
	layout: TmuxLayoutNode,
	cols: number,
	rows: number,
	cover: PaneCover,
	zoomedId?: string | null,
): TmuxLayoutNode {
	const sx = (v: number) => Math.round((v * cols) / Math.max(1, layout.width));
	const sy = (v: number) => Math.round((v * rows) / Math.max(1, layout.height));
	const walk = (n: TmuxLayoutNode): TmuxLayoutNode => {
		const x = sx(n.x);
		const y = sy(n.y);
		const rect = { x, y, width: sx(n.x + n.width) - x, height: sy(n.y + n.height) - y };
		if (n.type !== "leaf") return { ...n, ...rect, children: n.children?.map(walk) };
		const zoomed = zoomedId != null && n.blockId !== undefined && paneIdFromLayout(n.blockId) === zoomedId;
		const fit = coverFit(zoomed ? { x: 0, y: 0, width: cols, height: rows } : rect, cols, rows, cover);
		return { ...n, ...rect, fit: fit ?? undefined };
	};
	return { ...walk(layout), x: 0, y: 0, width: cols, height: rows };
}

// Extract per-pane {cols, rows} from a TmuxLayoutNode tree.
// TmuxLayoutNode width/height = pane cols/rows, or a leaf's `fit` where a cover reaches it.
export function extractPaneSizes(
	node: TmuxLayoutNode,
): Map<string, { cols: number; rows: number }> {
	const sizes = new Map<string, { cols: number; rows: number }>();
	function walk(n: TmuxLayoutNode) {
		if (n.type === "leaf" && n.blockId !== undefined) {
			sizes.set(paneIdFromLayout(n.blockId), {
				cols: n.fit?.cols ?? n.width,
				rows: n.fit?.rows ?? n.height,
			});
		}
		if (n.children) {
			n.children.forEach(walk);
		}
	}
	walk(node);
	return sizes;
}
