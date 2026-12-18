import { drawCustomGlyph, isCustomGlyph } from "./box";

/**
 * Glyphs rasterized by the browser's own 2D canvas (so every font, CJK and
 * color emoji the system has is available) into slots of one texture. A slot
 * is one cell; a wide glyph takes two side by side.
 */

export interface CellMetrics {
	/** Device pixels. */
	cellW: number;
	cellH: number;
	/** CSS font size times the device pixel ratio. */
	fontPx: number;
	family: string;
}

export const VARIANT_BOLD = 1;
export const VARIANT_ITALIC = 2;

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
export const ATLAS_SIZE = 2048;

/** Where the atlas's pixels go: a WebGPU or a WebGL texture of ATLAS_SIZE square. */
export interface AtlasSink {
	/** Premultiplied RGBA, `w * h * 4` bytes, at (x, y). */
	write(x: number, y: number, w: number, h: number, px: Uint8ClampedArray): void;
	destroy(): void;
}

export class WebGpuAtlasSink implements AtlasSink {
	readonly texture: GPUTexture;

	constructor(private readonly device: GPUDevice) {
		this.texture = device.createTexture({
			size: [ATLAS_SIZE, ATLAS_SIZE],
			format: "rgba8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
		});
	}

	write(x: number, y: number, w: number, h: number, px: Uint8ClampedArray): void {
		this.device.queue.writeTexture({ texture: this.texture, origin: { x, y } }, px, { bytesPerRow: w * 4 }, { width: w, height: h });
	}

	destroy(): void {
		this.texture.destroy();
	}
}

export function fontString(m: CellMetrics, variant: number): string {
	return `${variant & VARIANT_ITALIC ? "italic " : ""}${variant & VARIANT_BOLD ? "bold " : ""}${m.fontPx}px ${m.family}`;
}

/** Where text sits in a cell: centred on the font's own box, as xterm.js does. */
export function baselineOf(m: CellMetrics, ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D): number {
	ctx.font = fontString(m, 0);
	const t = ctx.measureText("M");
	const ascent = t.fontBoundingBoxAscent ?? m.fontPx * 0.8;
	const descent = t.fontBoundingBoxDescent ?? m.fontPx * 0.2;
	return Math.round((m.cellH - (ascent + descent)) / 2 + ascent);
}

export class GlyphAtlas<S extends AtlasSink = AtlasSink> {
	readonly slotsPerRow: number;
	readonly size = ATLAS_SIZE;
	/** Bumped when the atlas is cleared, so views know their slots are gone. */
	generation = 0;
	private readonly capacity: number;
	private next = 0;
	private slots = new Map<string, number>();
	private ascii = new Int32Array(128 * 4).fill(-1);
	/**
	 * Glyphs drawn while a face that covers them was still downloading, so in
	 * a fallback. A web font split by unicode-range (M PLUS 1 Code is, into
	 * dozens of pieces) loads a piece the first time one of its characters is
	 * drawn; redrawing just these in place keeps the rest of the atlas.
	 */
	private provisional = new Map<number, { text: string; variant: number; cells: number }>();
	private colored: Uint8Array;
	private staging: OffscreenCanvas;
	private ctx: OffscreenCanvasRenderingContext2D;
	private baseline: number;

	constructor(
		readonly sink: S,
		readonly metrics: CellMetrics,
	) {
		this.slotsPerRow = Math.floor(ATLAS_SIZE / metrics.cellW);
		this.capacity = this.slotsPerRow * Math.floor(ATLAS_SIZE / metrics.cellH);
		this.colored = new Uint8Array(this.capacity);
		// One glyph at a time, read back on the CPU and written into its slot:
		// copying from a canvas the atlas's size cost a millisecond per frame
		// that added a glyph.
		this.staging = new OffscreenCanvas(metrics.cellW * 2, metrics.cellH);
		this.ctx = this.staging.getContext("2d", { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
		this.ctx.textBaseline = "alphabetic";
		this.baseline = baselineOf(metrics, this.ctx);
	}

	isColored(slot: number): boolean {
		return this.colored[slot] === 1;
	}

	/** The slot holding `text`, rasterizing it on first use. Returns -1 when the atlas is full. */
	slot(text: string, variant: number, wide: boolean): number {
		const code = text.length === 1 ? text.charCodeAt(0) : -1;
		if (code >= 0 && code < 128 && !wide) {
			const s = this.ascii[code * 4 + variant];
			if (s >= 0) return s;
		}
		const key = `${variant}${wide ? "w" : "n"}${text}`;
		const hit = this.slots.get(key);
		if (hit !== undefined) return hit;
		const need = wide ? 2 : 1;
		// A wide glyph's two slots must be on one atlas row.
		if (wide && this.next % this.slotsPerRow === this.slotsPerRow - 1) this.next++;
		if (this.next + need > this.capacity) return -1;
		const s = this.next;
		this.next += need;
		this.draw(s, text, variant, need);
		this.slots.set(key, s);
		const font = fontString(this.metrics, variant);
		if (typeof document !== "undefined" && document.fonts && !document.fonts.check(font, text)) {
			this.provisional.set(s, { text, variant, cells: need });
			void document.fonts.load(font, text).catch(() => {});
		}
		if (code >= 0 && code < 128 && !wide) this.ascii[code * 4 + variant] = s;
		return s;
	}

	private draw(slot: number, text: string, variant: number, cells: number): void {
		const { cellW, cellH } = this.metrics;
		const x = (slot % this.slotsPerRow) * cellW;
		const y = Math.floor(slot / this.slotsPerRow) * cellH;
		const w = cellW * cells;
		const ctx = this.ctx;
		ctx.clearRect(0, 0, this.staging.width, this.staging.height);
		ctx.save();
		ctx.font = fontString(this.metrics, variant);
		const color = EMOJI.test(text);
		this.colored[slot] = color ? 1 : 0;
		ctx.fillStyle = "#ffffff";
		const cp = text.codePointAt(0) ?? 0;
		if (text.length === 1 && isCustomGlyph(cp) && drawCustomGlyph(ctx, cp, 0, 0, w, cellH)) {
			ctx.restore();
			this.upload(x, y, w, cellH);
			return;
		}
		const measured = ctx.measureText(text).width;
		// A fallback font's glyph can be wider than its cells; it is squeezed
		// rather than cut off, as xterm.js's rescaleOverlappingGlyphs does.
		if (measured > w + 0.5) {
			ctx.scale(w / measured, 1);
			ctx.fillText(text, 0, this.baseline);
		} else {
			ctx.fillText(text, cells === 2 ? (w - measured) / 2 : 0, this.baseline);
		}
		ctx.restore();
		this.upload(x, y, w, cellH);
	}

	private upload(x: number, y: number, w: number, cellH: number): void {
		const img = this.ctx.getImageData(0, 0, w, cellH);
		const px = img.data;
		// The texture holds premultiplied color; the blend in the shader expects it.
		for (let i = 0; i < px.length; i += 4) {
			const a = px[i + 3];
			if (a !== 255) {
				px[i] = (px[i] * a) / 255;
				px[i + 1] = (px[i + 1] * a) / 255;
				px[i + 2] = (px[i + 2] * a) / 255;
			}
		}
		this.sink.write(x, y, w, cellH, px);
	}

	/** Draws again, in their slots, the glyphs whose fonts have arrived since. Returns whether any changed. */
	redrawProvisional(): boolean {
		let changed = false;
		for (const [slot, g] of this.provisional) {
			if (!document.fonts.check(fontString(this.metrics, g.variant), g.text)) continue;
			this.provisional.delete(slot);
			this.draw(slot, g.text, g.variant, g.cells);
			changed = true;
		}
		return changed;
	}

	get full(): boolean {
		return this.next >= this.capacity - 2;
	}

	/** Empties the atlas; every view must rebuild its cells afterwards. */
	clear(): void {
		this.slots.clear();
		this.provisional.clear();
		this.ascii.fill(-1);
		this.next = 0;
		this.generation++;
	}

	destroy(): void {
		this.sink.destroy();
	}
}
