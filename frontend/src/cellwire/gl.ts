import { CellGrid } from "../../../shared/cell-grid";
import { ATLAS_SIZE, type AtlasSink, type CellMetrics, GlyphAtlas } from "./atlas";
import { CellInstances, type ViewState, sameUniforms, viewUniforms } from "./instances";
import { ColorResolver } from "./theme";

const VERT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uint aA;
layout(location = 1) in uint aFg;
layout(location = 2) in uint aBg;
layout(location = 3) in uint aPos;
uniform vec2 uCell;
uniform vec2 uView;
uniform vec2 uCursor;
uniform vec4 uMisc;
uniform vec4 uSel;
uniform vec4 uSelColor;
uniform bool uFg;
out vec2 vTexel;
flat out vec4 vFg;
flat out vec4 vBg;
flat out uint vFlags;
out vec2 vLocal;
flat out uint vOutline;

const uint HAS_GLYPH = 1u;
const uint WIDE = 4u;
const uint UNDERLINE = 8u;
const uint STRIKE = 16u;

vec4 unpack(uint c) {
  return vec4(float(c & 255u), float((c >> 8) & 255u), float((c >> 16) & 255u), float(c >> 24)) / 255.0;
}

void main() {
  int vi = gl_VertexID % 6;
  vec2 c = vec2(vi == 1 || vi == 4 || vi == 5 ? 1.0 : 0.0, vi == 2 || vi == 3 || vi == 5 ? 1.0 : 0.0);
  float col = float(aPos & 0xffffu);
  float row = float(aPos >> 16);
  uint flags = aA >> 20;
  vec4 fg = unpack(aFg);
  vec4 bg = unpack(aBg);
  float idx = row * uMisc.z + col;
  if (idx >= uSel.x && idx < uSel.y) bg = vec4(mix(bg.rgb, uSelColor.rgb, uSelColor.a), 1.0);
  bool cursor = col == uCursor.x && row == uCursor.y;
  if (uMisc.y == 1.0 && cursor) { vec4 t = fg; fg = bg; bg = t; }
  float w = uFg && (flags & WIDE) != 0u ? 2.0 : 1.0;
  vec2 px = (vec2(col, row) + c * vec2(w, 1.0)) * uCell;
  gl_Position = vec4(px.x / uView.x * 2.0 - 1.0, 1.0 - px.y / uView.y * 2.0, 0.0, 1.0);
  if (uFg && (flags & (HAS_GLYPH | UNDERLINE | STRIKE)) == 0u) gl_Position = vec4(0.0);
  uint spr = uint(uMisc.x);
  uint slot = aA & 0xfffffu;
  vTexel = vec2(float(slot % spr), float(slot / spr)) * uCell + c * vec2(w, 1.0) * uCell;
  vFg = fg;
  vBg = bg;
  vFlags = flags;
  vLocal = c;
  vOutline = !uFg && uMisc.y == 2.0 && cursor ? 1u : 0u;
}
`;

const FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform vec2 uCell;
uniform bool uFg;
uniform highp sampler2D uAtlas;
in vec2 vTexel;
flat in vec4 vFg;
flat in vec4 vBg;
flat in uint vFlags;
in vec2 vLocal;
flat in uint vOutline;
out vec4 outColor;

const uint HAS_GLYPH = 1u;
const uint COLORED = 2u;
const uint UNDERLINE = 8u;
const uint STRIKE = 16u;

void main() {
  if (!uFg) {
    if (vOutline == 1u) {
      vec2 px = vLocal * uCell;
      if (px.x < 1.0 || px.y < 1.0 || px.x > uCell.x - 1.0 || px.y > uCell.y - 1.0) { outColor = vec4(vFg.rgb, 1.0); return; }
    }
    outColor = vec4(vBg.rgb, 1.0);
    return;
  }
  // The atlas is drawn at the canvas's own pixel size, so a texel is read
  // exactly rather than sampled.
  vec4 t = texelFetch(uAtlas, ivec2(floor(vTexel)), 0);
  vec4 o = vec4(0.0);
  if ((vFlags & HAS_GLYPH) != 0u) o = (vFlags & COLORED) != 0u ? t : vec4(vFg.rgb * t.a, t.a) * vFg.a;
  float y = vLocal.y;
  float line = 1.0 / uCell.y;
  if (((vFlags & UNDERLINE) != 0u && y > 0.92 - line && y <= 0.92) || ((vFlags & STRIKE) != 0u && abs(y - 0.55) < line * 0.5)) o = vec4(vFg.rgb, 1.0);
  outColor = o;
}
`;

class WebGlAtlasSink implements AtlasSink {
	readonly texture: WebGLTexture;

	constructor(private readonly gl: WebGL2RenderingContext) {
		this.texture = gl.createTexture() as WebGLTexture;
		gl.bindTexture(gl.TEXTURE_2D, this.texture);
		gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, ATLAS_SIZE, ATLAS_SIZE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
	}

	write(x: number, y: number, w: number, h: number, px: Uint8ClampedArray): void {
		const gl = this.gl;
		gl.bindTexture(gl.TEXTURE_2D, this.texture);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
	}

	destroy(): void {
		this.gl.deleteTexture(this.texture);
	}
}

/** Sizes kept rasterized: each is a texture of 16MB, and one pinch goes through twenty. */
const KEPT_ATLASES = 4;

const UNIFORMS = ["uCell", "uView", "uCursor", "uMisc", "uSel", "uSelColor", "uFg", "uAtlas"] as const;

/** Lost this often within the minute, a context is not worth making again. */
const LOSSES = 3;
const LOSSES_WITHIN_MS = 60_000;
/** Waits before each try at a new context: right after a GPU process dies none is given. */
const REVIVE_AFTER_MS = [0, 500, 1500];

let shared: CellwireGl | null | undefined;
let losses: number[] = [];
const revived = new Set<() => void>();
let glFailed: (what: string, error?: unknown) => void = () => {};

/** Told when the page can no longer draw with WebGL2 though it once could. */
export function setGlFailed(fn: typeof glFailed): void {
	glFailed = fn;
}

function made(): CellwireGl | null {
	if (shared === undefined) {
		shared = CellwireGl.create();
		console.log(`[cellwire] renderer: ${shared ? "webgl" : "none"}`);
	}
	return shared;
}

/** For what a terminal does with WebGL2 outside React, where no boundary hears it. */
export function reportGlFailure(what: string, error: unknown): void {
	glFailed(what, error);
}

/** Whether this page draws with WebGL2, one whose context is being made again included. */
export function glAvailable(): boolean {
	return made() !== null;
}

/** The page's context, or null while there is none to draw with. */
export function sharedGl(): CellwireGl | null {
	const g = made();
	return g && !g.lost ? g : null;
}

/** Calls back once a lost context has been replaced, for what was made in the old one. */
export function onGlRevived(fn: () => void): () => void {
	revived.add(fn);
	return () => revived.delete(fn);
}

function onLost(g: CellwireGl): void {
	if (shared !== g) return;
	// A browser takes contexts from pages in the background, which says nothing about this one.
	if (!document.hidden) {
		const now = Date.now();
		losses = [...losses.filter((t) => now - t < LOSSES_WITHIN_MS), now];
	}
	if (losses.length >= LOSSES) glFailed("WebGL context lost again and again");
	else revive(0);
}

function revive(attempt: number): void {
	setTimeout(() => {
		if (document.hidden) {
			document.addEventListener("visibilitychange", () => revive(attempt), { once: true });
			return;
		}
		const next = CellwireGl.create();
		if (next) {
			shared = next;
			console.log("[cellwire] WebGL context made again");
			for (const fn of revived) fn();
		} else if (attempt + 1 < REVIVE_AFTER_MS.length) revive(attempt + 1);
		else glFailed("no WebGL context after losing one");
	}, REVIVE_AFTER_MS[attempt]);
}

/**
 * Every terminal on the page drawn by one WebGL2 context, on a canvas that is
 * not on the page, because a page may hold only 16 contexts. A view is drawn
 * into the corner of the shared canvas and copied to its own 2D canvas in the
 * same task.
 */
export class CellwireGl {
	readonly canvas: HTMLCanvasElement;
	private views = new Set<GlView>();
	private atlases = new Map<string, GlyphAtlas<WebGlAtlasSink>>();
	private program: WebGLProgram;
	private loc: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
	private scheduled = false;
	lost = false;

	private constructor(
		readonly gl: WebGL2RenderingContext,
		canvas: HTMLCanvasElement,
	) {
		this.canvas = canvas;
		const compile = (type: number, src: string) => {
			const sh = gl.createShader(type) as WebGLShader;
			gl.shaderSource(sh, src);
			gl.compileShader(sh);
			if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? "shader");
			return sh;
		};
		const p = gl.createProgram() as WebGLProgram;
		gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT));
		gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FRAG));
		gl.linkProgram(p);
		if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link");
		this.program = p;
		this.loc = Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(p, n)])) as typeof this.loc;
		gl.useProgram(p);
		gl.uniform1i(this.loc.uAtlas, 0);
		gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
		gl.enable(gl.SCISSOR_TEST);
	}

	/**
	 * Null where WebGL2 is missing, would run in software (the context is
	 * refused rather than handed a CPU rasterizer slower than Canvas 2D), or
	 * draws no text.
	 */
	static create(): CellwireGl | null {
		try {
			const canvas = document.createElement("canvas");
			const gl = canvas.getContext("webgl2", {
				alpha: false,
				antialias: false,
				depth: false,
				stencil: false,
				premultipliedAlpha: true,
				preserveDrawingBuffer: true,
				failIfMajorPerformanceCaveat: true,
				powerPreference: "low-power",
			});
			if (!gl) return null;
			const g = new CellwireGl(gl, canvas);
			canvas.addEventListener("webglcontextlost", (e) => {
				e.preventDefault();
				g.lost = true;
				console.warn("[cellwire] WebGL context lost");
				onLost(g);
			});
			if (!g.selfTest()) {
				console.warn("[cellwire] WebGL2 drew no text in its self-test");
				return null;
			}
			return g;
		} catch (err) {
			console.warn("[cellwire] WebGL2 unavailable:", err);
			return null;
		}
	}

	private selfTest(): boolean {
		const metrics: CellMetrics = { cellW: 16, cellH: 32, fontPx: 24, family: "monospace" };
		const grid = new CellGrid();
		grid.cols = 2;
		grid.rows = 1;
		grid.cp = new Uint32Array([0x2588, 0x2588]);
		grid.st = new Uint32Array(2);
		grid.wd = new Uint8Array([1, 1]);
		grid.dirty = new Uint8Array(1);
		const view = new GlView(this, null, metrics, () => ({
			grid,
			colors: new ColorResolver({ background: "#000000", foreground: "#ffffff", light: false }),
			selection: null,
			selectionColor: [0, 0, 0, 0],
			cursor: "none",
		}));
		try {
			if (!view.draw()) return false;
			const gl = this.gl;
			const px = new Uint8Array(32 * 32 * 4);
			gl.readPixels(0, this.canvas.height - 32, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, px);
			let lit = 0;
			for (let i = 0; i < px.length; i += 4) if (px[i] > 128 && px[i + 1] > 128 && px[i + 2] > 128) lit++;
			return lit > 32 * 32 * 0.3;
		} catch {
			return false;
		} finally {
			view.destroy();
		}
	}

	atlas(metrics: CellMetrics): GlyphAtlas<WebGlAtlasSink> {
		const key = `${metrics.family}|${metrics.fontPx}|${metrics.cellW}|${metrics.cellH}`;
		let a = this.atlases.get(key);
		if (!a) {
			this.dropUnusedAtlases();
			a = new GlyphAtlas(new WebGlAtlasSink(this.gl), metrics);
			this.atlases.set(key, a);
		}
		return a;
	}

	private dropUnusedAtlases(): void {
		const used = new Set([...this.views].map((v) => v.atlas));
		for (const [key, a] of this.atlases) {
			if (this.atlases.size < KEPT_ATLASES) return;
			if (used.has(a)) continue;
			a.sink.destroy();
			this.atlases.delete(key);
		}
	}

	clearAtlases(): void {
		for (const a of this.atlases.values()) a.clear();
		this.requestRender();
	}

	redrawProvisional(): void {
		let changed = false;
		for (const a of this.atlases.values()) changed = a.redrawProvisional() || changed;
		if (changed) this.requestRender();
	}

	add(view: GlView): void {
		this.views.add(view);
	}

	forget(view: GlView): void {
		this.views.delete(view);
	}

	requestRender(): void {
		if (this.scheduled || this.lost) return;
		this.scheduled = true;
		requestAnimationFrame(() => {
			this.scheduled = false;
			try {
				for (const v of this.views) v.draw();
			} catch (err) {
				glFailed("drawing a frame failed", err);
			}
		});
	}

	/** Draws `n` cells of `vao` into the top-left `w` x `h` of the shared canvas. */
	drawCells(vao: WebGLVertexArrayObject, n: number, w: number, h: number, u: Float32Array, atlas: WebGlAtlasSink): void {
		const { gl, canvas, loc } = this;
		// Grown, never shrunk: a resize reallocates the drawing buffer.
		if (canvas.width < w || canvas.height < h) {
			canvas.width = Math.max(canvas.width, w);
			canvas.height = Math.max(canvas.height, h);
		}
		const y = canvas.height - h;
		gl.viewport(0, y, w, h);
		gl.scissor(0, y, w, h);
		gl.clearColor(0, 0, 0, 1);
		gl.clear(gl.COLOR_BUFFER_BIT);
		gl.useProgram(this.program);
		gl.uniform2f(loc.uCell, u[0], u[1]);
		gl.uniform2f(loc.uView, u[2], u[3]);
		gl.uniform2f(loc.uCursor, u[6], u[7]);
		gl.uniform4f(loc.uMisc, u[8], u[9], u[10], u[11]);
		gl.uniform4f(loc.uSel, u[12], u[13], u[14], u[15]);
		gl.uniform4f(loc.uSelColor, u[16], u[17], u[18], u[19]);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
		gl.bindVertexArray(vao);
		gl.disable(gl.BLEND);
		gl.uniform1i(loc.uFg, 0);
		gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
		gl.enable(gl.BLEND);
		gl.uniform1i(loc.uFg, 1);
		gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
		gl.bindVertexArray(null);
	}
}

export class GlView {
	private ctx: CanvasRenderingContext2D | null;
	readonly atlas: GlyphAtlas<WebGlAtlasSink>;
	private cells = new CellInstances();
	private vao: WebGLVertexArrayObject;
	private buf: WebGLBuffer;
	private lastUniform: Float32Array | null = null;
	private destroyed = false;

	constructor(
		private readonly owner: CellwireGl,
		readonly canvas: HTMLCanvasElement | null,
		readonly metrics: CellMetrics,
		private readonly state: () => ViewState,
	) {
		this.ctx = canvas ? (canvas.getContext("2d", { alpha: false }) as CanvasRenderingContext2D) : null;
		this.atlas = owner.atlas(metrics);
		const gl = owner.gl;
		this.vao = gl.createVertexArray() as WebGLVertexArrayObject;
		this.buf = gl.createBuffer() as WebGLBuffer;
		gl.bindVertexArray(this.vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
		for (let i = 0; i < 4; i++) {
			gl.enableVertexAttribArray(i);
			gl.vertexAttribIPointer(i, 1, gl.UNSIGNED_INT, 16, i * 4);
			gl.vertexAttribDivisor(i, 1);
		}
		gl.bindVertexArray(null);
		if (canvas) owner.add(this);
	}

	set invalid(v: boolean) {
		this.cells.invalid = v;
	}

	/** Its context is gone; the owner mounts a view on the next one. */
	get lost(): boolean {
		return this.owner.lost;
	}

	destroy(): void {
		this.destroyed = true;
		this.owner.forget(this);
		if (this.owner.lost) return;
		this.owner.gl.deleteVertexArray(this.vao);
		this.owner.gl.deleteBuffer(this.buf);
	}

	/** Draws this view if anything changed; with no canvas of its own it is left on the shared one. */
	draw(): boolean {
		if (this.destroyed || this.owner.lost) return false;
		const s = this.state();
		const grid = s.grid;
		if (grid.cols === 0 || grid.rows === 0) return false;
		if (this.atlas.full) this.atlas.clear();
		const cells = this.cells;
		const { resized, ranges } = cells.update(s, this.atlas);
		const gl = this.owner.gl;
		const w = Math.max(1, grid.cols * this.metrics.cellW);
		const h = Math.max(1, grid.rows * this.metrics.cellH);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
		if (resized) {
			if (this.canvas) {
				this.canvas.width = w;
				this.canvas.height = h;
			}
			gl.bufferData(gl.ARRAY_BUFFER, cells.data, gl.DYNAMIC_DRAW);
		} else {
			const rowWords = grid.cols * 4;
			for (const [start, end] of ranges) {
				gl.bufferSubData(gl.ARRAY_BUFFER, start * rowWords * 4, cells.data, start * rowWords, (end - start) * rowWords);
			}
		}
		let changed = ranges.length > 0;
		const u = viewUniforms(s, this.metrics, this.atlas);
		if (!sameUniforms(this.lastUniform, u)) {
			this.lastUniform = u;
			changed = true;
		}
		if (!changed) return false;
		this.owner.drawCells(this.vao, grid.cols * grid.rows, w, h, u, this.atlas.sink);
		this.ctx?.drawImage(this.owner.canvas, 0, 0, w, h, 0, 0, w, h);
		return true;
	}
}
