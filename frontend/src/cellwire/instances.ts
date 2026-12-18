import type { CellGrid } from "../../../shared/cell-grid";
import { ATTR_BOLD, ATTR_INVISIBLE, ATTR_ITALIC, ATTR_STRIKE, ATTR_UNDERLINE, WIDTH_SPACER, WIDTH_WIDE } from "../../../shared/cellwire";
import { type CellMetrics, type GlyphAtlas, VARIANT_BOLD, VARIANT_ITALIC } from "./atlas";
import type { ColorResolver } from "./theme";

export const F_GLYPH = 1;
export const F_COLORED = 2;
export const F_WIDE = 4;
export const F_UNDERLINE = 8;
export const F_STRIKE = 16;

const rgba = (rgb: number): number => (((rgb >> 16) & 0xff) | (rgb & 0xff00) | ((rgb & 0xff) << 16) | (0xff << 24)) >>> 0;

export interface Selection {
	/** Cell indexes in reading order, end exclusive. */
	start: number;
	end: number;
}

export type CursorMode = "none" | "block" | "outline";

/** What a view needs from its owner on every draw. */
export interface ViewState {
	grid: CellGrid;
	colors: ColorResolver;
	selection: Selection | null;
	/** [r, g, b, alpha] of the selection wash, each 0..1. */
	selectionColor: [number, number, number, number];
	cursor: CursorMode;
}

/**
 * One instance per cell, four words each: atlas slot with flags, foreground,
 * background, position. Shared by the WebGPU and the WebGL2 views, which
 * upload the same words and differ only in how they draw them.
 */
export class CellInstances {
	data = new Uint32Array(0);
	cols = 0;
	rows = 0;
	private generation = -1;
	private styles: unknown = null;
	private colors: ColorResolver | null = null;
	private resolvedFg = new Uint32Array(0);
	private resolvedBg = new Uint32Array(0);
	private resolvedCount = 0;
	/** Forces the next update to rebuild every row. */
	invalid = true;

	/**
	 * Rebuilds the rows that changed and returns them as [start, end) row
	 * ranges; `resized` means the buffer behind `data` has to be made again.
	 */
	update(s: ViewState, atlas: GlyphAtlas): { resized: boolean; ranges: Array<[number, number]> } {
		const grid = s.grid;
		let resized = false;
		if (grid.cols !== this.cols || grid.rows !== this.rows) {
			this.cols = grid.cols;
			this.rows = grid.rows;
			this.data = new Uint32Array(grid.cols * grid.rows * 4);
			resized = true;
		}
		const restyled = this.resolveStyles(s);
		const all = resized || restyled || grid.allDirty || this.invalid || this.generation !== atlas.generation;
		this.generation = atlas.generation;
		this.invalid = false;
		const ranges: Array<[number, number]> = [];
		if (all) {
			for (let y = 0; y < grid.rows; y++) this.buildRow(grid, y, atlas);
			ranges.push([0, grid.rows]);
		} else {
			let y = 0;
			while (y < grid.rows) {
				if (!grid.dirty[y]) {
					y++;
					continue;
				}
				const start = y;
				while (y < grid.rows && grid.dirty[y]) this.buildRow(grid, y++, atlas);
				ranges.push([start, y]);
			}
		}
		grid.clean();
		return { resized, ranges };
	}

	/** Resolved colors per style id, kept until the style table or the theme changes. */
	private resolveStyles(s: ViewState): boolean {
		const { grid, colors } = s;
		let reset = false;
		if (grid.styles !== this.styles || colors !== this.colors) {
			this.styles = grid.styles;
			this.colors = colors;
			this.resolvedCount = 0;
			reset = true;
		}
		const n = grid.styles.length;
		if (this.resolvedFg.length < n) {
			const fg = new Uint32Array(Math.max(64, n * 2));
			const bg = new Uint32Array(fg.length);
			fg.set(this.resolvedFg.subarray(0, this.resolvedCount));
			bg.set(this.resolvedBg.subarray(0, this.resolvedCount));
			this.resolvedFg = fg;
			this.resolvedBg = bg;
		}
		for (let i = this.resolvedCount; i < n; i++) {
			const style = grid.styles[i];
			if (!style) continue;
			const [f, b] = colors.resolve(style);
			this.resolvedFg[i] = rgba(f);
			this.resolvedBg[i] = rgba(b);
		}
		this.resolvedCount = n;
		return reset;
	}

	private buildRow(grid: CellGrid, y: number, atlas: GlyphAtlas): void {
		const instances = this.data;
		const cols = grid.cols;
		for (let x = 0; x < cols; x++) {
			const i = y * cols + x;
			const st = grid.st[i];
			const attrs = grid.styles[st]?.attrs ?? 0;
			let flags = 0;
			let slot = 0;
			const width = grid.wd[i];
			if (width !== WIDTH_SPACER && !(attrs & ATTR_INVISIBLE)) {
				const text = grid.cellText(i);
				if (text !== " ") {
					const variant = (attrs & ATTR_BOLD ? VARIANT_BOLD : 0) | (attrs & ATTR_ITALIC ? VARIANT_ITALIC : 0);
					const wide = width === WIDTH_WIDE;
					slot = atlas.slot(text, variant, wide);
					if (slot < 0) slot = 0;
					else {
						flags |= F_GLYPH;
						if (atlas.isColored(slot)) flags |= F_COLORED;
						if (wide) flags |= F_WIDE;
					}
				}
			}
			if (attrs & ATTR_UNDERLINE) flags |= F_UNDERLINE;
			if (attrs & ATTR_STRIKE) flags |= F_STRIKE;
			const o = i * 4;
			instances[o] = (slot | (flags << 20)) >>> 0;
			instances[o + 1] = this.resolvedFg[st];
			instances[o + 2] = this.resolvedBg[st];
			instances[o + 3] = (x | (y << 16)) >>> 0;
		}
	}
}

/**
 * The per-draw values both shaders read, in the WebGPU uniform block's layout:
 * cell, view, atlas, cursor (vec2 each), misc (slotsPerRow, cursor mode, cols,
 * unused), selection (start, end, unused, unused), selection color.
 */
export function viewUniforms(s: ViewState, metrics: CellMetrics, atlas: GlyphAtlas): Float32Array {
	const grid = s.grid;
	const cursorMode = grid.cursor.visible ? (s.cursor === "block" ? 1 : s.cursor === "outline" ? 2 : 0) : 0;
	const sel = s.selection;
	const u = new Float32Array(20);
	u[0] = metrics.cellW;
	u[1] = metrics.cellH;
	u[2] = grid.cols * metrics.cellW;
	u[3] = grid.rows * metrics.cellH;
	u[4] = atlas.size;
	u[5] = atlas.size;
	u[6] = grid.cursor.x;
	u[7] = grid.cursor.y;
	u[8] = atlas.slotsPerRow;
	u[9] = cursorMode;
	u[10] = grid.cols;
	u[12] = sel ? sel.start : -1;
	u[13] = sel ? sel.end : -1;
	u.set(s.selectionColor, 16);
	return u;
}

export function sameUniforms(a: Float32Array | null, b: Float32Array): boolean {
	if (!a) return false;
	for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
	return true;
}
