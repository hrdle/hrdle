import {
  FLAG_ALT_SCREEN,
  FLAG_BRACKETED_PASTE,
  FLAG_CURSOR_VISIBLE,
  FLAG_KEYFRAME,
  FLAG_MOUSE_TRACKING,
  MSG_FRAME,
  MSG_HISTORY,
  Reader,
  readStyles,
  SEG_CLUSTER,
  SEG_NARROW,
  SEG_ONE,
  SEG_ONE_WIDE,
  SEG_SPACER,
  SEG_WIDE,
  type Style,
  WIDTH_SPACER,
} from './protocol';

const utf8 = new TextDecoder();

/** One row's cells, as kept for scrollback. */
export interface Row {
  cp: Uint32Array;
  st: Uint32Array;
  wd: Uint8Array;
  clusters?: Map<number, string>;
}

export interface ApplyResult {
  type: 'frame' | 'history';
  seq?: number;
  keyframe?: boolean;
  requestId?: number;
}

const HISTORY_CACHE_ROWS = 5000;

/**
 * The client's copy of one terminal screen, rebuilt from FRAME messages. It
 * holds no parser: everything it knows arrives as cells.
 */
export class CellGrid {
  cols = 0;
  rows = 0;
  cp = new Uint32Array(0);
  st = new Uint32Array(0);
  wd = new Uint8Array(0);
  /** Grapheme clusters by cell index, for cells whose text is more than one codepoint. */
  clusters = new Map<number, string>();
  styles: Style[] = [];
  defaultFg = 0xcccccc;
  defaultBg = 0x000000;
  cursor = { x: 0, y: 0, visible: true };
  altScreen = false;
  bracketedPaste = false;
  mouseTracking = false;
  historyLength = 0;
  seq = 0;
  /** Rows changed since the renderer last cleared them. */
  dirty = new Uint8Array(0);
  allDirty = true;
  /** Scrollback rows by index (0 = oldest the server holds). Sparse: filled by scrolling and by history answers. */
  history = new Map<number, Row>();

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

  apply(bytes: Uint8Array): ApplyResult {
    const r = new Reader(bytes);
    const type = r.u8();
    if (type === MSG_FRAME) return this.applyFrame(r);
    if (type === MSG_HISTORY) return this.applyHistory(r);
    throw new Error(`cellwire: unknown message type ${type}`);
  }

  private applyFrame(r: Reader): ApplyResult {
    const flags = r.u8();
    const seq = r.u32();
    const cols = r.u16();
    const rows = r.u16();
    const keyframe = (flags & FLAG_KEYFRAME) !== 0;
    if (keyframe || cols !== this.cols || rows !== this.rows) {
      this.resize(cols, rows);
      this.styles = [];
    }
    this.seq = seq;
    this.cursor.x = r.u16();
    this.cursor.y = r.u16();
    this.cursor.visible = (flags & FLAG_CURSOR_VISIBLE) !== 0;
    const alt = (flags & FLAG_ALT_SCREEN) !== 0;
    if (alt !== this.altScreen) this.allDirty = true;
    this.altScreen = alt;
    this.bracketedPaste = (flags & FLAG_BRACKETED_PASTE) !== 0;
    this.mouseTracking = (flags & FLAG_MOUSE_TRACKING) !== 0;
    const prevHistory = this.historyLength;
    this.historyLength = r.u32();
    if (this.historyLength < prevHistory) this.history.clear();
    const fg = r.u24();
    const bg = r.u24();
    if (fg !== this.defaultFg || bg !== this.defaultBg) this.allDirty = true;
    this.defaultFg = fg;
    this.defaultBg = bg;
    if (keyframe) this.history.clear();
    readStyles(r, this.styles);
    const scroll = r.varint();
    if (scroll > 0) this.scrollUp(scroll);
    const runs = r.varint();
    for (let i = 0; i < runs; i++) {
      const row = r.varint();
      const col = r.varint();
      this.readCells(r, row * this.cols + col, (row + 1) * this.cols, this.cp, this.st, this.wd, this.clusters);
      this.dirty[row] = 1;
    }
    return { type: 'frame', seq, keyframe };
  }

  private applyHistory(r: Reader): ApplyResult {
    const requestId = r.u32();
    const start = r.u32();
    const count = r.u16();
    const cols = r.u16();
    readStyles(r, this.styles);
    for (let i = 0; i < count; i++) {
      const row: Row = { cp: new Uint32Array(cols), st: new Uint32Array(cols), wd: new Uint8Array(cols).fill(1) };
      const clusters = new Map<number, string>();
      this.readCells(r, 0, cols, row.cp, row.st, row.wd, clusters);
      if (clusters.size) row.clusters = clusters;
      this.keepHistory(start + i, row);
    }
    return { type: 'history', requestId };
  }

  /** Reads one `cells` block into the arrays from index `at`; `limit` is the end of its row. */
  private readCells(
    r: Reader,
    at: number,
    limit: number,
    cp: Uint32Array,
    st: Uint32Array,
    wd: Uint8Array,
    clusters: Map<number, string>,
  ): void {
    const segments = r.varint();
    let i = at;
    for (let s = 0; s < segments; s++) {
      const head = r.varint();
      const style = Math.floor(head / 8);
      const kind = head % 8;
      if (kind === SEG_SPACER) {
        const k = r.varint();
        for (let j = 0; j < k && i < limit; j++, i++) {
          cp[i] = 0;
          st[i] = style;
          wd[i] = WIDTH_SPACER;
          clusters.delete(i);
        }
        continue;
      }
      const width = kind === SEG_CLUSTER ? r.varint() : 0;
      const text =
        kind === SEG_ONE || kind === SEG_ONE_WIDE ? String.fromCodePoint(r.varint()) : utf8.decode(r.take(r.varint()));
      if (kind === SEG_CLUSTER) {
        if (i >= limit) continue;
        cp[i] = text.codePointAt(0) ?? 0;
        st[i] = style;
        wd[i] = width;
        clusters.set(i, text);
        i++;
        if (width === 2 && i < limit) {
          cp[i] = 0;
          st[i] = style;
          wd[i] = WIDTH_SPACER;
          clusters.delete(i);
          i++;
        }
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
        if (wide && i < limit) {
          cp[i] = 0;
          st[i] = style;
          wd[i] = WIDTH_SPACER;
          clusters.delete(i);
          i++;
        }
      }
    }
  }

  private scrollUp(n: number): void {
    const { cols, rows } = this;
    const k = Math.min(n, rows);
    if (!this.altScreen) {
      for (let y = 0; y < k; y++) this.keepHistory(this.historyLength - k + y, this.copyRow(y));
    }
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

  private copyRow(y: number): Row {
    const a = y * this.cols;
    const b = a + this.cols;
    const row: Row = { cp: this.cp.slice(a, b), st: this.st.slice(a, b), wd: this.wd.slice(a, b) };
    for (const [i, s] of this.clusters) {
      if (i >= a && i < b) (row.clusters ??= new Map()).set(i - a, s);
    }
    return row;
  }

  private keepHistory(index: number, row: Row): void {
    if (index < 0) return;
    this.history.delete(index);
    this.history.set(index, row);
    if (this.history.size > HISTORY_CACHE_ROWS) {
      const oldest = this.history.keys().next().value;
      if (oldest !== undefined) this.history.delete(oldest);
    }
  }

  /** The text of a cell, or '' for the right half of a wide one. */
  cellText(i: number, clusters = this.clusters, cp = this.cp, wd = this.wd): string {
    if (wd[i] === WIDTH_SPACER) return '';
    const c = clusters.get(i);
    if (c) return c;
    const code = cp[i];
    return code === 0 ? ' ' : String.fromCodePoint(code);
  }

  rowText(y: number): string {
    let s = '';
    const a = y * this.cols;
    for (let x = 0; x < this.cols; x++) s += this.cellText(a + x);
    return s.replace(/\s+$/, '');
  }

  /** The screen as text, one line per row, trailing spaces removed. */
  text(): string {
    const out: string[] = [];
    for (let y = 0; y < this.rows; y++) out.push(this.rowText(y));
    return out.join('\n');
  }

  /**
   * Text between two cell positions on the screen, inclusive, for copying a
   * selection. Rows are joined with newlines.
   */
  textRange(from: { x: number; y: number }, to: { x: number; y: number }): string {
    const [a, b] = from.y < to.y || (from.y === to.y && from.x <= to.x) ? [from, to] : [to, from];
    const lines: string[] = [];
    for (let y = a.y; y <= b.y; y++) {
      const x0 = y === a.y ? a.x : 0;
      const x1 = y === b.y ? b.x : this.cols - 1;
      let s = '';
      for (let x = x0; x <= x1; x++) s += this.cellText(y * this.cols + x);
      lines.push(y === b.y ? s : s.replace(/\s+$/, ''));
    }
    return lines.join('\n');
  }

  /** Clears the dirty marks; renderers call this once they have drawn. */
  clean(): void {
    this.dirty.fill(0);
    this.allDirty = false;
  }

  /** History rows in [start, start+count) the client does not hold, for a `history` request. */
  missingHistory(start: number, count: number): { start: number; count: number } | null {
    let lo = -1;
    let hi = -1;
    for (let i = Math.max(0, start); i < Math.min(this.historyLength, start + count); i++) {
      if (!this.history.has(i)) {
        if (lo < 0) lo = i;
        hi = i;
      }
    }
    return lo < 0 ? null : { start: lo, count: hi - lo + 1 };
  }
}
