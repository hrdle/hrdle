import type { CellGrid } from "../../../shared/cell-grid";
import { ATTR_BOLD, ATTR_INVISIBLE, ATTR_ITALIC, ATTR_STRIKE, ATTR_UNDERLINE, WIDTH_SPACER, WIDTH_WIDE } from "../../../shared/cellwire";
import { drawCustomGlyph, isCustomGlyph } from "./box";
import { type CellMetrics, VARIANT_BOLD, VARIANT_ITALIC, baselineOf, fontString } from "./atlas";
import type { ViewState } from "./instances";

const css = (rgb: number): string => `#${rgb.toString(16).padStart(6, "0")}`;
const mixCss = (a: number, b: number, t: number): string => {
	const ch = (s: number) => Math.round(((a >> s) & 0xff) * (1 - t) + ((b >> s) & 0xff) * t) << s;
	return css(ch(16) | ch(8) | ch(0));
};

/**
 * The same grid drawn with a 2D canvas, for browsers where WebGPU is missing
 * or failed its self-test. Only rows that changed are redrawn.
 */
export class Canvas2DView {
	private ctx: CanvasRenderingContext2D;
	private cols = 0;
	private rows = 0;
	private baseline: number;
	private lastCursor = "";
	private lastSelection = "";
	private resolved: Array<[number, number]> = [];
	private styles: unknown = null;
	private colors: unknown = null;
	private destroyed = false;
	invalid = true;

	constructor(
		readonly canvas: HTMLCanvasElement,
		readonly metrics: CellMetrics,
		private readonly state: () => ViewState,
	) {
		this.ctx = canvas.getContext("2d", { alpha: false }) as CanvasRenderingContext2D;
		this.baseline = baselineOf(metrics, this.ctx);
	}

	destroy(): void {
		this.destroyed = true;
	}

	render(): boolean {
		if (this.destroyed) return false;
		const s = this.state();
		const g = s.grid;
		if (g.cols === 0 || g.rows === 0) return false;
		let all = g.allDirty || this.invalid;
		this.invalid = false;
		if (g.cols !== this.cols || g.rows !== this.rows) {
			this.cols = g.cols;
			this.rows = g.rows;
			this.canvas.width = g.cols * this.metrics.cellW;
			this.canvas.height = g.rows * this.metrics.cellH;
			this.ctx = this.canvas.getContext("2d", { alpha: false }) as CanvasRenderingContext2D;
			this.ctx.textBaseline = "alphabetic";
			all = true;
		}
		if (g.styles !== this.styles || s.colors !== this.colors) {
			this.styles = g.styles;
			this.colors = s.colors;
			this.resolved = [];
			all = true;
		}
		const extra = new Set<number>();
		const cursorKey = `${g.cursor.x},${g.cursor.y},${g.cursor.visible},${s.cursor}`;
		if (cursorKey !== this.lastCursor) {
			const py = Number(this.lastCursor.split(",")[1]);
			if (Number.isFinite(py)) extra.add(py);
			extra.add(g.cursor.y);
			this.lastCursor = cursorKey;
		}
		const sel = s.selection;
		const selKey = sel ? `${sel.start},${sel.end}` : "";
		if (selKey !== this.lastSelection) {
			// Selection spans rows; redraw every row it covered before or covers now.
			for (const key of [this.lastSelection, selKey]) {
				if (!key) continue;
				const [a, b] = key.split(",").map(Number);
				for (let y = Math.floor(a / g.cols); y <= Math.floor((b - 1) / g.cols) && y < g.rows; y++) extra.add(y);
			}
			this.lastSelection = selKey;
		}
		let drew = false;
		for (let y = 0; y < g.rows; y++) {
			if (all || g.dirty[y] || extra.has(y)) {
				this.drawRow(s, y);
				drew = true;
			}
		}
		g.clean();
		return drew;
	}

	private colorsOf(s: ViewState, id: number): [number, number] {
		let c = this.resolved[id];
		if (!c) {
			c = s.colors.resolve(s.grid.styles[id] ?? s.grid.styles[0]);
			this.resolved[id] = c;
		}
		return c;
	}

	private drawRow(s: ViewState, y: number): void {
		const g: CellGrid = s.grid;
		const ctx = this.ctx;
		const { cellW, cellH } = this.metrics;
		const top = y * cellH;
		const sel = s.selection;
		const [sr, sg, sb, sa] = s.selectionColor;
		const selRgb = (Math.round(sr * 255) << 16) | (Math.round(sg * 255) << 8) | Math.round(sb * 255);
		const cursorHere = g.cursor.visible && g.cursor.y === y && s.cursor !== "none";
		for (let x = 0; x < g.cols; x++) {
			const i = y * g.cols + x;
			const id = g.st[i];
			const attrs = g.styles[id]?.attrs ?? 0;
			let [fg, bg] = this.colorsOf(s, id);
			let bgCss = css(bg);
			if (sel && i >= sel.start && i < sel.end) bgCss = mixCss(bg, selRgb, sa);
			const isCursor = cursorHere && g.cursor.x === x;
			if (isCursor && s.cursor === "block") {
				[fg, bg] = [bg, fg];
				bgCss = css(bg);
			}
			const wide = g.wd[i] === WIDTH_WIDE;
			const w = wide ? cellW * 2 : cellW;
			ctx.fillStyle = bgCss;
			ctx.fillRect(x * cellW, top, w, cellH);
			if (isCursor && s.cursor === "outline") {
				ctx.strokeStyle = css(fg);
				ctx.lineWidth = 1;
				ctx.strokeRect(x * cellW + 0.5, top + 0.5, cellW - 1, cellH - 1);
			}
			if (g.wd[i] !== WIDTH_SPACER && !(attrs & ATTR_INVISIBLE)) {
				const text = g.cellText(i);
				ctx.fillStyle = css(fg);
				const cp = text.codePointAt(0) ?? 0;
				if (text.length === 1 && isCustomGlyph(cp)) {
					drawCustomGlyph(ctx, cp, x * cellW, top, w, cellH);
				} else if (text !== " ") {
					const variant = (attrs & ATTR_BOLD ? VARIANT_BOLD : 0) | (attrs & ATTR_ITALIC ? VARIANT_ITALIC : 0);
					ctx.font = fontString(this.metrics, variant);
					ctx.fillText(text, x * cellW, top + this.baseline, w);
				}
				if (attrs & ATTR_UNDERLINE) ctx.fillRect(x * cellW, top + Math.round(cellH * 0.92) - 1, w, 1);
				if (attrs & ATTR_STRIKE) ctx.fillRect(x * cellW, top + Math.round(cellH * 0.55), w, 1);
			}
			if (wide) x++;
		}
	}
}
