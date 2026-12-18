import { CellGrid } from "../../../shared/cell-grid";
import { ATTR_BOLD, ATTR_INVISIBLE, ATTR_ITALIC, ATTR_STRIKE, ATTR_UNDERLINE, WIDTH_SPACER, WIDTH_WIDE } from "../../../shared/cellwire";
import { type CellMetrics, GlyphAtlas, VARIANT_BOLD, VARIANT_ITALIC } from "./atlas";
import { ColorResolver } from "./theme";

const SHADER = /* wgsl */ `
struct U {
  cell: vec2f,
  view: vec2f,
  atlas: vec2f,
  cursor: vec2f,
  // slotsPerRow, cursor mode (0 none, 1 block, 2 outline), cols, unused
  misc: vec4f,
  // selection start and end as cell indexes, end exclusive
  sel: vec4f,
  selColor: vec4f,
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var atlasTex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

struct Inst {
  @location(0) a: u32,
  @location(1) fg: u32,
  @location(2) bg: u32,
  @location(3) pos: u32,
};

struct VOut {
  @builtin(position) p: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) fg: vec4f,
  @location(2) @interpolate(flat) bg: vec4f,
  @location(3) @interpolate(flat) flags: u32,
  @location(4) local: vec2f,
  @location(5) @interpolate(flat) outline: u32,
};

const HAS_GLYPH = 1u;
const COLORED = 2u;
const WIDE = 4u;
const UNDERLINE = 8u;
const STRIKE = 16u;

fn corner(vi: u32) -> vec2f {
  var c = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(0, 1), vec2f(0, 1), vec2f(1, 0), vec2f(1, 1));
  return c[vi];
}

fn place(col: f32, row: f32, c: vec2f, w: f32) -> vec4f {
  let px = (vec2f(col, row) + c * vec2f(w, 1.0)) * u.cell;
  return vec4f(px.x / u.view.x * 2.0 - 1.0, 1.0 - px.y / u.view.y * 2.0, 0.0, 1.0);
}

fn isCursor(col: f32, row: f32) -> bool {
  return col == u.cursor.x && row == u.cursor.y;
}

fn colors(inst: Inst, col: f32, row: f32) -> array<vec4f, 2> {
  var fg = unpack4x8unorm(inst.fg);
  var bg = unpack4x8unorm(inst.bg);
  let idx = row * u.misc.z + col;
  if (idx >= u.sel.x && idx < u.sel.y) {
    bg = vec4f(mix(bg.rgb, u.selColor.rgb, u.selColor.a), 1.0);
  }
  if (u.misc.y == 1.0 && isCursor(col, row)) {
    let t = fg; fg = bg; bg = t;
  }
  return array<vec4f, 2>(fg, bg);
}

@vertex fn vsBg(@builtin(vertex_index) vi: u32, inst: Inst) -> VOut {
  let col = f32(inst.pos & 0xffffu);
  let row = f32(inst.pos >> 16u);
  let c = corner(vi);
  let cs = colors(inst, col, row);
  var o: VOut;
  o.p = place(col, row, c, 1.0);
  o.uv = vec2f(0.0);
  o.fg = cs[0];
  o.bg = cs[1];
  o.flags = inst.a >> 20u;
  o.local = c;
  o.outline = select(0u, 1u, u.misc.y == 2.0 && isCursor(col, row));
  return o;
}

@fragment fn fsBg(v: VOut) -> @location(0) vec4f {
  if (v.outline == 1u) {
    let px = v.local * u.cell;
    if (px.x < 1.0 || px.y < 1.0 || px.x > u.cell.x - 1.0 || px.y > u.cell.y - 1.0) {
      return vec4f(v.fg.rgb, 1.0);
    }
  }
  return vec4f(v.bg.rgb, 1.0);
}

@vertex fn vsFg(@builtin(vertex_index) vi: u32, inst: Inst) -> VOut {
  let col = f32(inst.pos & 0xffffu);
  let row = f32(inst.pos >> 16u);
  let flags = inst.a >> 20u;
  let slot = inst.a & 0xfffffu;
  let c = corner(vi);
  let w = select(1.0, 2.0, (flags & WIDE) != 0u);
  let cs = colors(inst, col, row);
  var o: VOut;
  o.p = place(col, row, c, w);
  if ((flags & (HAS_GLYPH | UNDERLINE | STRIKE)) == 0u) {
    o.p = vec4f(0.0, 0.0, 0.0, 0.0);
  }
  // Integer division: a GPU's float divide is approximate, and a slot on an
  // exact multiple of the row length would be read from the row above.
  let spr = u32(u.misc.x);
  let origin = vec2f(f32(slot % spr), f32(slot / spr)) * u.cell;
  o.uv = (origin + c * vec2f(w, 1.0) * u.cell) / u.atlas;
  o.fg = cs[0];
  o.bg = cs[1];
  o.flags = flags;
  o.local = c;
  o.outline = 0u;
  return o;
}

@fragment fn fsFg(v: VOut) -> @location(0) vec4f {
  let t = textureSampleLevel(atlasTex, samp, v.uv, 0.0);
  var out = vec4f(0.0);
  if ((v.flags & HAS_GLYPH) != 0u) {
    out = select(vec4f(v.fg.rgb * t.a, t.a) * v.fg.a, t, (v.flags & COLORED) != 0u);
  }
  let y = v.local.y;
  let line = 1.0 / u.cell.y;
  if (((v.flags & UNDERLINE) != 0u && y > 0.92 - line && y <= 0.92) || ((v.flags & STRIKE) != 0u && abs(y - 0.55) < line * 0.5)) {
    out = vec4f(v.fg.rgb, 1.0);
  }
  return out;
}
`;

const F_GLYPH = 1;
const F_COLORED = 2;
const F_WIDE = 4;
const F_UNDERLINE = 8;
const F_STRIKE = 16;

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
 * Shared by every terminal on the page: one GPU device, one pipeline pair and
 * one glyph atlas per font. Views are drawn together in one command buffer per
 * animation frame, so a screen of many terminals is one submit and holds no
 * WebGL context (Chrome allows 16).
 */
export class CellwireGpu {
	private views = new Set<GpuView>();
	private atlases = new Map<string, GlyphAtlas>();
	readonly layout: GPUBindGroupLayout;
	readonly bgPipeline: GPURenderPipeline;
	readonly fgPipeline: GPURenderPipeline;
	readonly sampler: GPUSampler;
	private scheduled = false;
	lost = false;

	private constructor(
		readonly device: GPUDevice,
		readonly format: GPUTextureFormat,
	) {
		const module = device.createShaderModule({ code: SHADER });
		this.layout = device.createBindGroupLayout({
			entries: [
				{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
				{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
				{ binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
			],
		});
		const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
		const buffers: GPUVertexBufferLayout[] = [
			{
				arrayStride: 16,
				stepMode: "instance",
				attributes: [
					{ shaderLocation: 0, offset: 0, format: "uint32" },
					{ shaderLocation: 1, offset: 4, format: "uint32" },
					{ shaderLocation: 2, offset: 8, format: "uint32" },
					{ shaderLocation: 3, offset: 12, format: "uint32" },
				],
			},
		];
		this.bgPipeline = device.createRenderPipeline({
			layout: pipelineLayout,
			vertex: { module, entryPoint: "vsBg", buffers },
			fragment: { module, entryPoint: "fsBg", targets: [{ format }] },
		});
		this.fgPipeline = device.createRenderPipeline({
			layout: pipelineLayout,
			vertex: { module, entryPoint: "vsFg", buffers },
			fragment: {
				module,
				entryPoint: "fsFg",
				targets: [
					{
						format,
						blend: {
							color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
							alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
						},
					},
				],
			},
		});
		this.sampler = device.createSampler({ magFilter: "nearest", minFilter: "linear" });
	}

	/**
	 * Null where WebGPU is missing or does not draw text: a software adapter
	 * (Chromium with no GPU) drew backgrounds only and reported no error, so a
	 * glyph is drawn and read back before anything trusts the device.
	 */
	static async create(): Promise<CellwireGpu | null> {
		const gpu = (globalThis.navigator as Navigator | undefined)?.gpu;
		if (!gpu) return null;
		try {
			const adapter = await gpu.requestAdapter({ powerPreference: "low-power" });
			if (!adapter) return null;
			const device = await adapter.requestDevice();
			const g = new CellwireGpu(device, gpu.getPreferredCanvasFormat());
			device.addEventListener("uncapturederror", (e) =>
				console.error("[cellwire] WebGPU error:", (e as GPUUncapturedErrorEvent).error.message),
			);
			device.lost.then((info) => {
				g.lost = true;
				console.error("[cellwire] WebGPU device lost:", info.message);
			});
			if (!(await g.selfTest())) {
				console.warn("[cellwire] WebGPU drew no text in its self-test; using Canvas 2D");
				device.destroy();
				return null;
			}
			return g;
		} catch (err) {
			console.warn("[cellwire] WebGPU unavailable:", err);
			return null;
		}
	}

	private async selfTest(): Promise<boolean> {
		const metrics: CellMetrics = { cellW: 16, cellH: 32, fontPx: 24, family: "monospace" };
		const grid = new CellGrid();
		grid.cols = 2;
		grid.rows = 1;
		grid.cp = new Uint32Array([0x2588, 0x2588]);
		grid.st = new Uint32Array(2);
		grid.wd = new Uint8Array([1, 1]);
		grid.dirty = new Uint8Array(1);
		const texture = this.device.createTexture({
			size: [32, 32],
			format: this.format,
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
		});
		const view = new GpuView(this, null, metrics, () => ({
			grid,
			colors: new ColorResolver({ background: "#000000", foreground: "#ffffff", light: false }),
			selection: null,
			selectionColor: [0, 0, 0, 0],
			cursor: "none",
		}));
		const buffer = this.device.createBuffer({ size: 256 * 32, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
		try {
			const encoder = this.device.createCommandEncoder();
			view.encode(encoder, texture.createView());
			encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: 256 }, [32, 32]);
			this.device.queue.submit([encoder.finish()]);
			await buffer.mapAsync(GPUMapMode.READ);
			const px = new Uint8Array(buffer.getMappedRange());
			let lit = 0;
			for (let y = 0; y < 32; y++) {
				for (let x = 0; x < 32; x++) {
					const o = y * 256 + x * 4;
					if (px[o] > 128 && px[o + 1] > 128 && px[o + 2] > 128) lit++;
				}
			}
			buffer.unmap();
			return lit > 32 * 32 * 0.3;
		} catch {
			return false;
		} finally {
			view.destroy();
			buffer.destroy();
			texture.destroy();
		}
	}

	atlas(metrics: CellMetrics): GlyphAtlas {
		const key = `${metrics.family}|${metrics.fontPx}|${metrics.cellW}|${metrics.cellH}`;
		let a = this.atlases.get(key);
		if (!a) {
			a = new GlyphAtlas(this.device, metrics);
			this.atlases.set(key, a);
		}
		return a;
	}

	/** Drops every atlas, as a font that has just loaded needs; views rebuild on their next draw. */
	clearAtlases(): void {
		for (const a of this.atlases.values()) a.clear();
		this.requestRender();
	}

	/** A font has arrived: glyphs drawn in a fallback while it loaded are drawn again. */
	redrawProvisional(): void {
		let changed = false;
		for (const a of this.atlases.values()) changed = a.redrawProvisional() || changed;
		if (changed) this.requestRender();
	}

	add(view: GpuView): void {
		this.views.add(view);
	}

	forget(view: GpuView): void {
		this.views.delete(view);
	}

	/** Draws every view that changed, once, at the next animation frame. */
	requestRender(): void {
		if (this.scheduled || this.lost) return;
		this.scheduled = true;
		requestAnimationFrame(() => {
			this.scheduled = false;
			this.renderAll();
		});
	}

	renderAll(): void {
		const encoder = this.device.createCommandEncoder();
		let drawn = 0;
		for (const v of this.views) if (v.encode(encoder)) drawn++;
		if (drawn > 0) this.device.queue.submit([encoder.finish()]);
	}
}

export class GpuView {
	private context: GPUCanvasContext | null;
	private atlas: GlyphAtlas;
	private instances = new Uint32Array(0);
	private instanceBuf: GPUBuffer | null = null;
	private uniformBuf: GPUBuffer;
	private bindGroup: GPUBindGroup;
	private cols = 0;
	private rows = 0;
	private generation = -1;
	private styles: unknown = null;
	private colors: ColorResolver | null = null;
	private resolvedFg = new Uint32Array(0);
	private resolvedBg = new Uint32Array(0);
	private resolvedCount = 0;
	private lastUniform = "";
	private destroyed = false;
	/** Forces the next draw to rebuild every row. */
	invalid = true;

	constructor(
		private readonly gpu: CellwireGpu,
		readonly canvas: HTMLCanvasElement | null,
		readonly metrics: CellMetrics,
		private readonly state: () => ViewState,
	) {
		this.context = canvas ? (canvas.getContext("webgpu") as GPUCanvasContext) : null;
		this.context?.configure({ device: gpu.device, format: gpu.format, alphaMode: "opaque" });
		this.atlas = gpu.atlas(metrics);
		this.uniformBuf = gpu.device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.bindGroup = gpu.device.createBindGroup({
			layout: gpu.layout,
			entries: [
				{ binding: 0, resource: { buffer: this.uniformBuf } },
				{ binding: 1, resource: this.atlas.texture.createView() },
				{ binding: 2, resource: gpu.sampler },
			],
		});
		if (canvas) gpu.add(this);
	}

	destroy(): void {
		this.destroyed = true;
		this.gpu.forget(this);
		this.instanceBuf?.destroy();
		this.uniformBuf.destroy();
	}

	private ensureSize(grid: CellGrid): boolean {
		if (grid.cols === this.cols && grid.rows === this.rows && this.instanceBuf) return false;
		this.cols = grid.cols;
		this.rows = grid.rows;
		if (this.canvas) {
			this.canvas.width = Math.max(1, grid.cols * this.metrics.cellW);
			this.canvas.height = Math.max(1, grid.rows * this.metrics.cellH);
		}
		this.instances = new Uint32Array(grid.cols * grid.rows * 4);
		this.instanceBuf?.destroy();
		this.instanceBuf = this.gpu.device.createBuffer({
			size: Math.max(16, this.instances.byteLength),
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		});
		return true;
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

	private buildRow(grid: CellGrid, y: number): void {
		const { instances, atlas } = this;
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

	/** Records this view's draw if anything changed. `target` replaces the canvas, for the self-test. */
	encode(encoder: GPUCommandEncoder, target?: GPUTextureView): boolean {
		if (this.destroyed) return false;
		const s = this.state();
		const grid = s.grid;
		if (grid.cols === 0 || grid.rows === 0) return false;
		const resized = this.ensureSize(grid);
		if (this.atlas.full) this.atlas.clear();
		const restyled = this.resolveStyles(s);
		const all = resized || restyled || grid.allDirty || this.invalid || this.generation !== this.atlas.generation;
		this.generation = this.atlas.generation;
		this.invalid = false;
		const buf = this.instanceBuf as GPUBuffer;
		const rowWords = grid.cols * 4;
		let changed = all;
		if (all) {
			for (let y = 0; y < grid.rows; y++) this.buildRow(grid, y);
			this.gpu.device.queue.writeBuffer(buf, 0, this.instances);
		} else {
			// Contiguous dirty rows go up in one write.
			let y = 0;
			while (y < grid.rows) {
				if (!grid.dirty[y]) {
					y++;
					continue;
				}
				const start = y;
				while (y < grid.rows && grid.dirty[y]) this.buildRow(grid, y++);
				this.gpu.device.queue.writeBuffer(buf, start * rowWords * 4, this.instances, start * rowWords, (y - start) * rowWords);
				changed = true;
			}
		}
		grid.clean();

		const cursorMode = grid.cursor.visible ? (s.cursor === "block" ? 1 : s.cursor === "outline" ? 2 : 0) : 0;
		const sel = s.selection;
		const u = new Float32Array(20);
		u[0] = this.metrics.cellW;
		u[1] = this.metrics.cellH;
		u[2] = grid.cols * this.metrics.cellW;
		u[3] = grid.rows * this.metrics.cellH;
		u[4] = this.atlas.size;
		u[5] = this.atlas.size;
		u[6] = grid.cursor.x;
		u[7] = grid.cursor.y;
		u[8] = this.atlas.slotsPerRow;
		u[9] = cursorMode;
		u[10] = grid.cols;
		u[12] = sel ? sel.start : -1;
		u[13] = sel ? sel.end : -1;
		u.set(s.selectionColor, 16);
		const key = u.join(",");
		if (key !== this.lastUniform) {
			this.lastUniform = key;
			this.gpu.device.queue.writeBuffer(this.uniformBuf, 0, u);
			changed = true;
		}
		if (!changed && !target) return false;

		const view = target ?? this.context?.getCurrentTexture().createView();
		if (!view) return false;
		const pass = encoder.beginRenderPass({
			colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
		});
		pass.setBindGroup(0, this.bindGroup);
		pass.setVertexBuffer(0, buf);
		const n = grid.cols * grid.rows;
		pass.setPipeline(this.gpu.bgPipeline);
		pass.draw(6, n);
		pass.setPipeline(this.gpu.fgPipeline);
		pass.draw(6, n);
		pass.end();
		return true;
	}
}
