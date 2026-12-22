import {
  type CellStyle,
  FLAG_ALT_SCREEN,
  FLAG_BRACKETED_PASTE,
  FLAG_CURSOR_VISIBLE,
  FLAG_KEYFRAME,
  MSG_FRAME,
  Reader,
  readStyles,
  SEG_CLUSTER,
  SEG_ONE,
  SEG_ONE_WIDE,
  SEG_SPACER,
  SEG_WIDE,
  WIDTH_SPACER,
} from './cellwire';

const utf8 = new TextDecoder();

/** Far past any screen, and little enough to make: a size is the one number the bytes after it do not bound. */
const MAX_CELLS = 1 << 22;

export interface FrameResult {
  seq: number;
  keyframe: boolean;
}

/**
 * The page's copy of one block's screen, rebuilt from cellwire frames. It
 * holds no parser: everything it knows arrives as cells.
 */
export class CellGrid {
  cols = 0;
  rows = 0;
  cp = new Uint32Array(0);
  st = new Uint32Array(0);
  wd = new Uint8Array(0);
  clusters = new Map<number, string>();
  styles: CellStyle[] = [{ fg: 0, bg: 0, attrs: 0 }];
  cursor = { x: 0, y: 0, visible: false };
  altScreen = false;
  bracketedPaste = false;
  history = 0;
  offset = 0;
  seq = 0;
  /** Rows changed since a renderer last cleared them. */
  dirty = new Uint8Array(0);
  allDirty = true;

  private resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.cp = new Uint32Array(cols * rows);
    this.st = new Uint32Array(cols * rows);
    this.wd = new Uint8Array(cols * rows).fill(1);
    this.clusters.clear();
    this.dirty = new Uint8Array(rows);
    this.allDirty = true;
  }

  apply(bytes: Uint8Array): FrameResult {
    const r = new Reader(bytes);
    const type = r.u8();
    if (type !== MSG_FRAME) throw new Error(`cellwire: unknown message type ${type}`);
    const flags = r.u8();
    const seq = r.u32();
    const cols = r.u16();
    const rows = r.u16();
    if (cols * rows > MAX_CELLS) throw new RangeError(`cellwire: a screen of ${cols}x${rows}`);
    const keyframe = (flags & FLAG_KEYFRAME) !== 0;
    if (keyframe || cols !== this.cols || rows !== this.rows) {
      this.resize(cols, rows);
      this.styles = [{ fg: 0, bg: 0, attrs: 0 }];
    }
    this.seq = seq;
    const cx = r.u16();
    const cy = r.u16();
    const visible = (flags & FLAG_CURSOR_VISIBLE) !== 0;
    if (cx !== this.cursor.x || cy !== this.cursor.y || visible !== this.cursor.visible) {
      if (this.cursor.y < rows) this.dirty[this.cursor.y] = 1;
      if (cy < rows) this.dirty[cy] = 1;
    }
    this.cursor = { x: cx, y: cy, visible };
    const alt = (flags & FLAG_ALT_SCREEN) !== 0;
    if (alt !== this.altScreen) this.allDirty = true;
    this.altScreen = alt;
    this.bracketedPaste = (flags & FLAG_BRACKETED_PASTE) !== 0;
    this.history = r.u32();
    this.offset = r.u32();
    readStyles(r, this.styles);
    const scroll = r.varint();
    if (scroll > 0) this.scrollUp(scroll);
    const runs = r.count(3);
    for (let i = 0; i < runs; i++) {
      const row = r.varint();
      const col = r.varint();
      if (row >= rows || col > cols) throw new RangeError(`cellwire: a run at ${col},${row} of ${cols}x${rows}`);
      this.readCells(r, row * this.cols + col, (row + 1) * this.cols);
      this.dirty[row] = 1;
    }
    return { seq, keyframe };
  }

  private readCells(r: Reader, at: number, limit: number): void {
    const { cp, st, wd, clusters } = this;
    const segments = r.count(2);
    let i = at;
    const spacer = (style: number) => {
      cp[i] = 0;
      st[i] = style;
      wd[i] = WIDTH_SPACER;
      clusters.delete(i);
      i++;
    };
    for (let s = 0; s < segments; s++) {
      const head = r.varint();
      const style = Math.floor(head / 8);
      const kind = head % 8;
      if (kind === SEG_SPACER) {
        const k = r.varint();
        for (let j = 0; j < k && i < limit; j++) spacer(style);
        continue;
      }
      const width = kind === SEG_CLUSTER ? r.varint() : 0;
      const text = kind === SEG_ONE || kind === SEG_ONE_WIDE ? String.fromCodePoint(r.varint()) : utf8.decode(r.take(r.varint()));
      if (kind === SEG_CLUSTER) {
        if (i >= limit) continue;
        cp[i] = text.codePointAt(0) ?? 0;
        st[i] = style;
        wd[i] = width;
        clusters.set(i, text);
        i++;
        if (width === 2 && i < limit) spacer(style);
        continue;
      }
      const wide = kind === SEG_WIDE || kind === SEG_ONE_WIDE;
      for (const ch of text) {
        if (i >= limit) break;
        cp[i] = ch.codePointAt(0) ?? 0;
        st[i] = style;
        wd[i] = wide ? 2 : 1;
        clusters.delete(i);
        i++;
        if (wide && i < limit) spacer(style);
      }
    }
  }

  private scrollUp(n: number): void {
    const { cols, rows } = this;
    const k = Math.min(n, rows);
    this.cp.copyWithin(0, k * cols);
    this.st.copyWithin(0, k * cols);
    this.wd.copyWithin(0, k * cols);
    this.cp.fill(0, (rows - k) * cols);
    this.st.fill(0, (rows - k) * cols);
    this.wd.fill(1, (rows - k) * cols);
    if (this.clusters.size) {
      const moved = new Map<number, string>();
      for (const [i, s] of this.clusters) if (i >= k * cols) moved.set(i - k * cols, s);
      this.clusters = moved;
    }
    this.allDirty = true;
  }

  /** The text of a cell: '' for the right half of a wide one, ' ' for an empty one. */
  cellText(i: number): string {
    if (this.wd[i] === WIDTH_SPACER) return '';
    const c = this.clusters.get(i);
    if (c) return c;
    const code = this.cp[i];
    return code === 0 ? ' ' : String.fromCodePoint(code);
  }

  /** Row y's text, trailing spaces kept: a URL that runs to the last column is told apart by its length. */
  rowText(y: number): string {
    let s = '';
    const a = y * this.cols;
    for (let x = 0; x < this.cols; x++) s += this.cellText(a + x);
    return s;
  }

  /**
   * The text between two cells in reading order, inclusive, rows joined with
   * newlines and each row's trailing spaces dropped, as a copy takes it.
   */
  textRange(from: { x: number; y: number }, to: { x: number; y: number }): string {
    const [a, b] = from.y < to.y || (from.y === to.y && from.x <= to.x) ? [from, to] : [to, from];
    const lines: string[] = [];
    for (let y = a.y; y <= b.y; y++) {
      const x0 = y === a.y ? a.x : 0;
      const x1 = y === b.y ? b.x : this.cols - 1;
      let s = '';
      for (let x = x0; x <= x1; x++) s += this.cellText(y * this.cols + x);
      lines.push(s.replace(/\s+$/, ''));
    }
    return lines.join('\n');
  }

  /** Clears the dirty marks; a renderer calls this once it has drawn. */
  clean(): void {
    this.dirty.fill(0);
    this.allDirty = false;
  }
}
