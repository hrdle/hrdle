import type { CellGrid } from '../grid';
import {
  ATTR_BOLD,
  ATTR_FAINT,
  ATTR_INVERSE,
  ATTR_INVISIBLE,
  ATTR_ITALIC,
  ATTR_STRIKE,
  ATTR_UNDERLINE,
  WIDTH_SPACER,
  WIDTH_WIDE,
} from '../protocol';
import { type FontSpec, GlyphAtlas, VARIANT_BOLD, VARIANT_ITALIC } from './atlas';

const SHADER = /* wgsl */ `
struct U {
  cell: vec2f,
  view: vec2f,
  atlas: vec2f,
  cursor: vec2f,
  slotsPerRow: f32,
  rowOffset: f32,
  pad: vec2f,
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

fn colors(inst: Inst, col: f32, row: f32) -> array<vec4f, 2> {
  var fg = unpack4x8unorm(inst.fg);
  var bg = unpack4x8unorm(inst.bg);
  if (col == u.cursor.x && row == u.cursor.y) {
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
  return o;
}

@fragment fn fsBg(v: VOut) -> @location(0) vec4f {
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
  let spr = u32(u.slotsPerRow);
  let origin = vec2f(f32(slot % spr), f32(slot / spr)) * u.cell;
  o.uv = (origin + c * vec2f(w, 1.0) * u.cell) / u.atlas;
  o.fg = cs[0];
  o.bg = cs[1];
  o.flags = flags;
  o.local = c;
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

function rgba(rgb: number, alpha = 255): number {
  return (((rgb >> 16) & 0xff) | (rgb & 0xff00) | ((rgb & 0xff) << 16) | (alpha << 24)) >>> 0;
}

function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 0xff) * (1 - t) + ((b >> s) & 0xff) * t) << s;
  return ch(16) | ch(8) | ch(0);
}

export interface ViewOptions {
  font: FontSpec;
  /** Draw these instead of the server's default colors. */
  theme?: { fg?: number; bg?: number };
}

/**
 * Shared by every view: one device, one pipeline pair and one glyph atlas per
 * font. Views are drawn together in one command buffer by `renderAll`, so a
 * screen full of boxes is one submit, and none of them holds a WebGL context.
 */
export class CellwireGpu {
  /** Where the time of the last `renderAll` calls went, in ms, summed until reset. */
  readonly stats = { buildMs: 0, uploadMs: 0, encodeMs: 0, submitMs: 0, glyphs: 0, calls: 0 };
  private views = new Set<GpuView>();
  private atlases = new Map<string, GlyphAtlas>();
  readonly layout: GPUBindGroupLayout;
  readonly bgPipeline: GPURenderPipeline;
  readonly fgPipeline: GPURenderPipeline;
  readonly sampler: GPUSampler;

  private constructor(
    readonly device: GPUDevice,
    readonly format: GPUTextureFormat,
  ) {
    const module = device.createShaderModule({ code: SHADER });
    this.layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
    const buffers: GPUVertexBufferLayout[] = [
      {
        arrayStride: 16,
        stepMode: 'instance',
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'uint32' },
          { shaderLocation: 1, offset: 4, format: 'uint32' },
          { shaderLocation: 2, offset: 8, format: 'uint32' },
          { shaderLocation: 3, offset: 12, format: 'uint32' },
        ],
      },
    ];
    this.bgPipeline = device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vsBg', buffers },
      fragment: { module, entryPoint: 'fsBg', targets: [{ format }] },
    });
    this.fgPipeline = device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vsFg', buffers },
      fragment: {
        module,
        entryPoint: 'fsFg',
        targets: [
          {
            format,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            },
          },
        ],
      },
    });
    this.sampler = device.createSampler({ magFilter: 'nearest', minFilter: 'linear' });
  }

  /** Null where WebGPU is not available; use the canvas2d renderer there. */
  static async create(): Promise<CellwireGpu | null> {
    const gpu = (globalThis.navigator as Navigator | undefined)?.gpu;
    if (!gpu) return null;
    const adapter = await gpu.requestAdapter({ powerPreference: 'low-power' });
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    // A validation error otherwise only leaves a blank canvas behind.
    device.addEventListener('uncapturederror', (e) => console.error('cellwire: WebGPU error:', (e as GPUUncapturedErrorEvent).error.message));
    device.lost.then((info) => console.error('cellwire: WebGPU device lost:', info.message));
    return new CellwireGpu(device, gpu.getPreferredCanvasFormat());
  }

  atlas(font: FontSpec): GlyphAtlas {
    const key = `${font.family}|${font.size}|${font.lineHeight ?? 1.2}|${font.devicePixelRatio ?? 1}`;
    let a = this.atlases.get(key);
    if (!a) {
      a = new GlyphAtlas(this.device, font);
      this.atlases.set(key, a);
    }
    return a;
  }

  createView(canvas: HTMLCanvasElement | OffscreenCanvas, grid: CellGrid, opts: ViewOptions): GpuView {
    const v = new GpuView(this, canvas, grid, opts);
    this.views.add(v);
    return v;
  }

  /** @internal */
  forget(v: GpuView): void {
    this.views.delete(v);
  }

  /**
   * Draws every view whose grid changed since its last draw, in one submit.
   * Returns how many views were drawn.
   */
  renderAll(): number {
    const st = this.stats;
    st.calls++;
    const t0 = performance.now();
    const encoder = this.device.createCommandEncoder();
    let drawn = 0;
    for (const v of this.views) if (v.encode(encoder)) drawn++;
    const t1 = performance.now();
    for (const a of this.atlases.values()) a.upload();
    const t2 = performance.now();
    if (drawn > 0) this.device.queue.submit([encoder.finish()]);
    const t3 = performance.now();
    st.encodeMs += t1 - t0;
    st.uploadMs += t2 - t1;
    st.submitMs += t3 - t2;
    return drawn;
  }
}

export class GpuView {
  private context: GPUCanvasContext;
  private atlas: GlyphAtlas;
  private instances: Uint32Array<ArrayBuffer>;
  private instanceBuf: GPUBuffer | null = null;
  private uniformBuf: GPUBuffer;
  private bindGroup: GPUBindGroup;
  private cols = 0;
  private rows = 0;
  private generation = -1;
  private lastCursor = '';
  private destroyed = false;

  constructor(
    private readonly gpu: CellwireGpu,
    readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    readonly grid: CellGrid,
    private readonly opts: ViewOptions,
  ) {
    this.context = canvas.getContext('webgpu') as GPUCanvasContext;
    this.context.configure({ device: gpu.device, format: gpu.format, alphaMode: 'opaque' });
    this.atlas = gpu.atlas(opts.font);
    this.instances = new Uint32Array(0);
    this.uniformBuf = gpu.device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.bindGroup = gpu.device.createBindGroup({
      layout: gpu.layout,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: this.atlas.texture.createView() },
        { binding: 2, resource: this.gpu.sampler },
      ],
    });
  }

  /** Cell size in device pixels. */
  get cellSize(): { width: number; height: number } {
    return { width: this.atlas.cellW, height: this.atlas.cellH };
  }

  /** The cell under a point given in the canvas's CSS pixels, for selection and mouse reporting. */
  cellAt(cssX: number, cssY: number, cssWidth: number): { x: number; y: number } {
    const scale = this.canvas.width / cssWidth;
    return {
      x: Math.max(0, Math.min(this.cols - 1, Math.floor((cssX * scale) / this.atlas.cellW))),
      y: Math.max(0, Math.min(this.rows - 1, Math.floor((cssY * scale) / this.atlas.cellH))),
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.gpu.forget(this);
    this.instanceBuf?.destroy();
    this.uniformBuf.destroy();
  }

  private ensureSize(): boolean {
    const g = this.grid;
    if (g.cols === this.cols && g.rows === this.rows && this.instanceBuf) return false;
    this.cols = g.cols;
    this.rows = g.rows;
    this.canvas.width = Math.max(1, g.cols * this.atlas.cellW);
    this.canvas.height = Math.max(1, g.rows * this.atlas.cellH);
    this.instances = new Uint32Array(g.cols * g.rows * 4);
    this.instanceBuf?.destroy();
    this.instanceBuf = this.gpu.device.createBuffer({
      size: Math.max(16, this.instances.byteLength),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    return true;
  }

  private buildRow(y: number): void {
    const g = this.grid;
    const { instances, atlas } = this;
    const defFg = this.opts.theme?.fg ?? g.defaultFg;
    const defBg = this.opts.theme?.bg ?? g.defaultBg;
    const cols = g.cols;
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      const s = g.styles[g.st[i]] ?? { fg: defFg, bg: defBg, attrs: 0 };
      let fg = s.fg === g.defaultFg ? defFg : s.fg;
      let bg = s.bg === g.defaultBg ? defBg : s.bg;
      const attrs = s.attrs;
      if (attrs & ATTR_INVERSE) {
        const t = fg;
        fg = bg;
        bg = t;
      }
      if (attrs & ATTR_FAINT) fg = mix(fg, bg, 0.5);
      let flags = 0;
      let slot = 0;
      const width = g.wd[i];
      if (width !== WIDTH_SPACER && !(attrs & ATTR_INVISIBLE)) {
        const text = g.cellText(i);
        if (text !== ' ') {
          const variant = (attrs & ATTR_BOLD ? VARIANT_BOLD : 0) | (attrs & ATTR_ITALIC ? VARIANT_ITALIC : 0);
          const wide = width === WIDTH_WIDE;
          slot = atlas.slot(text, variant, wide);
          if (slot < 0) {
            slot = 0;
          } else {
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
      instances[o + 1] = rgba(fg);
      instances[o + 2] = rgba(bg);
      instances[o + 3] = (x | (y << 16)) >>> 0;
    }
  }

  /** @internal Records this view's draw into `encoder` if anything changed. */
  encode(encoder: GPUCommandEncoder): boolean {
    if (this.destroyed) return false;
    const g = this.grid;
    if (g.cols === 0 || g.rows === 0) return false;
    const resized = this.ensureSize();
    if (this.atlas.full) this.atlas.clear();
    const all = resized || g.allDirty || this.generation !== this.atlas.generation;
    this.generation = this.atlas.generation;
    const cursor = `${g.cursor.x},${g.cursor.y},${g.cursor.visible}`;
    let changed = all || cursor !== this.lastCursor;
    const buf = this.instanceBuf as GPUBuffer;
    const rowBytes = g.cols * 16;
    const tb = performance.now();
    if (all) {
      for (let y = 0; y < g.rows; y++) this.buildRow(y);
      this.gpu.device.queue.writeBuffer(buf, 0, this.instances);
    } else {
      // Contiguous dirty rows go up in one write.
      let y = 0;
      while (y < g.rows) {
        if (!g.dirty[y]) {
          y++;
          continue;
        }
        const start = y;
        while (y < g.rows && g.dirty[y]) this.buildRow(y++);
        this.gpu.device.queue.writeBuffer(buf, start * rowBytes, this.instances, start * g.cols * 4, (y - start) * g.cols * 4);
        changed = true;
      }
    }
    g.clean();
    this.gpu.stats.buildMs += performance.now() - tb;
    if (!changed) return false;
    this.lastCursor = cursor;

    const u = new Float32Array(16);
    u[0] = this.atlas.cellW;
    u[1] = this.atlas.cellH;
    u[2] = this.canvas.width;
    u[3] = this.canvas.height;
    u[4] = this.atlas.size;
    u[5] = this.atlas.size;
    u[6] = g.cursor.visible ? g.cursor.x : -1;
    u[7] = g.cursor.visible ? g.cursor.y : -1;
    u[8] = this.atlas.slotsPerRow;
    this.gpu.device.queue.writeBuffer(this.uniformBuf, 0, u);

    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setBindGroup(0, this.bindGroup);
    pass.setVertexBuffer(0, buf);
    const n = g.cols * g.rows;
    pass.setPipeline(this.gpu.bgPipeline);
    pass.draw(6, n);
    pass.setPipeline(this.gpu.fgPipeline);
    pass.draw(6, n);
    pass.end();
    return true;
  }
}
