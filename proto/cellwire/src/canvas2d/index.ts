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
import type { FontSpec } from '../webgpu/atlas';

function css(rgb: number): string {
  return `#${rgb.toString(16).padStart(6, '0')}`;
}

/**
 * The renderer for browsers without WebGPU: the same grid drawn with a 2D
 * canvas, redrawing only the rows that changed. Slower per cell, but it holds
 * no GPU context, so many boxes still fit on one page.
 */
export class Canvas2DView {
  private ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  private cellW: number;
  private cellH: number;
  private baseline: number;
  private px: number;
  private cols = 0;
  private rows = 0;
  private lastCursor: { x: number; y: number; visible: boolean } | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    readonly grid: CellGrid,
    private readonly opts: { font: FontSpec; theme?: { fg?: number; bg?: number } },
  ) {
    this.ctx = canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D;
    const dpr = opts.font.devicePixelRatio ?? 1;
    this.px = opts.font.size * dpr;
    this.ctx.font = this.font(0);
    const m = this.ctx.measureText('M');
    this.cellW = Math.max(1, Math.ceil(m.width));
    this.cellH = Math.max(1, Math.ceil(this.px * (opts.font.lineHeight ?? 1.2)));
    const ascent = m.fontBoundingBoxAscent ?? this.px * 0.8;
    const descent = m.fontBoundingBoxDescent ?? this.px * 0.2;
    this.baseline = Math.round((this.cellH - (ascent + descent)) / 2 + ascent);
  }

  private font(attrs: number): string {
    return `${attrs & ATTR_ITALIC ? 'italic ' : ''}${attrs & ATTR_BOLD ? 'bold ' : ''}${this.px}px ${this.opts.font.family}`;
  }

  /** Draws what changed. Returns false when nothing did. */
  render(): boolean {
    const g = this.grid;
    if (g.cols === 0) return false;
    let all = g.allDirty;
    if (g.cols !== this.cols || g.rows !== this.rows) {
      this.cols = g.cols;
      this.rows = g.rows;
      this.canvas.width = g.cols * this.cellW;
      this.canvas.height = g.rows * this.cellH;
      this.ctx = this.canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D;
      all = true;
    }
    const prev = this.lastCursor;
    const cur = g.cursor;
    const cursorMoved = !prev || prev.x !== cur.x || prev.y !== cur.y || prev.visible !== cur.visible;
    let drew = false;
    for (let y = 0; y < g.rows; y++) {
      if (all || g.dirty[y] || (cursorMoved && (y === cur.y || y === prev?.y))) {
        this.drawRow(y);
        drew = true;
      }
    }
    this.lastCursor = { ...cur };
    g.clean();
    return drew;
  }

  private drawRow(y: number): void {
    const g = this.grid;
    const ctx = this.ctx;
    const defFg = this.opts.theme?.fg ?? g.defaultFg;
    const defBg = this.opts.theme?.bg ?? g.defaultBg;
    const top = y * this.cellH;
    for (let x = 0; x < g.cols; x++) {
      const i = y * g.cols + x;
      const s = g.styles[g.st[i]] ?? { fg: defFg, bg: defBg, attrs: 0 };
      let fg = s.fg === g.defaultFg ? defFg : s.fg;
      let bg = s.bg === g.defaultBg ? defBg : s.bg;
      if (s.attrs & ATTR_INVERSE) [fg, bg] = [bg, fg];
      if (g.cursor.visible && g.cursor.x === x && g.cursor.y === y) [fg, bg] = [bg, fg];
      ctx.fillStyle = css(bg);
      ctx.fillRect(x * this.cellW, top, this.cellW, this.cellH);
      if (g.wd[i] === WIDTH_SPACER || s.attrs & ATTR_INVISIBLE) continue;
      const text = g.cellText(i);
      ctx.fillStyle = css(fg);
      ctx.globalAlpha = s.attrs & ATTR_FAINT ? 0.5 : 1;
      if (text !== ' ') {
        ctx.font = this.font(s.attrs);
        const w = g.wd[i] === WIDTH_WIDE ? this.cellW * 2 : this.cellW;
        if (g.wd[i] === WIDTH_WIDE) {
          // The right half's background was drawn before; paint it now so
          // the glyph is not cut by the next cell's fill.
          ctx.fillStyle = css(bg);
          ctx.fillRect((x + 1) * this.cellW, top, this.cellW, this.cellH);
          ctx.fillStyle = css(fg);
        }
        ctx.fillText(text, x * this.cellW, top + this.baseline, w);
      }
      if (s.attrs & ATTR_UNDERLINE) ctx.fillRect(x * this.cellW, top + this.cellH - 2, this.cellW, 1);
      if (s.attrs & ATTR_STRIKE) ctx.fillRect(x * this.cellW, top + this.cellH / 2, this.cellW, 1);
      ctx.globalAlpha = 1;
      if (g.wd[i] === WIDTH_WIDE) x++;
    }
  }
}
