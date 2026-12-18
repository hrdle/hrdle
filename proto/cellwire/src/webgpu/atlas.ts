/**
 * Glyphs rasterized by the browser's own 2D canvas (so every font, CJK and
 * color emoji the system has is available) into slots of one texture. A slot
 * is one cell; a wide glyph takes two side by side.
 */

export interface FontSpec {
  family: string;
  /** CSS pixels. */
  size: number;
  /** Multiple of size. */
  lineHeight?: number;
  devicePixelRatio?: number;
}

export const VARIANT_BOLD = 1;
export const VARIANT_ITALIC = 2;

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const ATLAS_SIZE = 2048;

export class GlyphAtlas {
  readonly cellW: number;
  readonly cellH: number;
  readonly texture: GPUTexture;
  readonly slotsPerRow: number;
  readonly size = ATLAS_SIZE;
  /** Bumped when the atlas is cleared, so views know their slots are gone. */
  generation = 0;
  private readonly capacity: number;
  private next = 0;
  private slots = new Map<string, number>();
  private ascii = new Int32Array(128 * 4).fill(-1);
  private colored: Uint8Array;
  private staging: OffscreenCanvas;
  private ctx: OffscreenCanvasRenderingContext2D;
  private readonly px: number;
  private readonly baseline: number;

  constructor(
    private readonly device: GPUDevice,
    readonly font: FontSpec,
  ) {
    const dpr = font.devicePixelRatio ?? 1;
    this.px = font.size * dpr;
    const probe = new OffscreenCanvas(8, 8).getContext('2d') as OffscreenCanvasRenderingContext2D;
    probe.font = this.fontString(0);
    const m = probe.measureText('M');
    this.cellW = Math.max(1, Math.ceil(m.width));
    this.cellH = Math.max(1, Math.ceil(this.px * (font.lineHeight ?? 1.2)));
    const ascent = m.fontBoundingBoxAscent ?? this.px * 0.8;
    const descent = m.fontBoundingBoxDescent ?? this.px * 0.2;
    this.baseline = Math.round((this.cellH - (ascent + descent)) / 2 + ascent);
    this.slotsPerRow = Math.floor(ATLAS_SIZE / this.cellW);
    this.capacity = this.slotsPerRow * Math.floor(ATLAS_SIZE / this.cellH);
    this.colored = new Uint8Array(this.capacity);
    this.texture = device.createTexture({
      size: [ATLAS_SIZE, ATLAS_SIZE],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    // One glyph at a time, read back on the CPU and written into its slot:
    // copying from a canvas the atlas's size cost a millisecond per frame
    // that added a glyph.
    this.staging = new OffscreenCanvas(this.cellW * 2, this.cellH);
    this.ctx = this.staging.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
    this.ctx.textBaseline = 'alphabetic';
  }

  private fontString(variant: number): string {
    return `${variant & VARIANT_ITALIC ? 'italic ' : ''}${variant & VARIANT_BOLD ? 'bold ' : ''}${this.px}px ${this.font.family}`;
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
    const key = `${variant}${wide ? 'w' : 'n'}${text}`;
    const hit = this.slots.get(key);
    if (hit !== undefined) return hit;
    const need = wide ? 2 : 1;
    // A wide glyph's two slots must be on one atlas row.
    if (wide && (this.next % this.slotsPerRow) === this.slotsPerRow - 1) this.next++;
    if (this.next + need > this.capacity) return -1;
    const s = this.next;
    this.next += need;
    this.draw(s, text, variant, need);
    this.slots.set(key, s);
    if (code >= 0 && code < 128 && !wide) this.ascii[code * 4 + variant] = s;
    return s;
  }

  /** Glyphs rasterized since creation. */
  rasterized = 0;

  private draw(slot: number, text: string, variant: number, cells: number): void {
    this.rasterized++;
    const x = (slot % this.slotsPerRow) * this.cellW;
    const y = Math.floor(slot / this.slotsPerRow) * this.cellH;
    const w = this.cellW * cells;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.staging.width, this.staging.height);
    ctx.save();
    ctx.font = this.fontString(variant);
    const color = EMOJI.test(text);
    this.colored[slot] = color ? 1 : 0;
    ctx.fillStyle = '#ffffff';
    const measured = ctx.measureText(text).width;
    // A fallback font's glyph can be wider than the cells it is given; it is
    // squeezed rather than cut off.
    if (measured > w) {
      ctx.scale(w / measured, 1);
      ctx.fillText(text, 0, this.baseline);
    } else {
      ctx.fillText(text, cells === 2 ? (w - measured) / 2 : 0, this.baseline);
    }
    ctx.restore();
    const img = ctx.getImageData(0, 0, w, this.cellH);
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
    this.device.queue.writeTexture({ texture: this.texture, origin: { x, y } }, px, { bytesPerRow: w * 4 }, { width: w, height: this.cellH });
  }

  get full(): boolean {
    return this.next >= this.capacity - 2;
  }

  /** Empties the atlas; every view must rebuild its cells afterwards. */
  clear(): void {
    this.slots.clear();
    this.ascii.fill(-1);
    this.next = 0;
    this.generation++;
  }

  /** Glyphs go to the texture as they are drawn; kept so callers need not know. */
  upload(): void {}
}
