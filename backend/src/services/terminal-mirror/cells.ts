import {
  FLAG_ALT_SCREEN,
  FLAG_BRACKETED_PASTE,
  FLAG_CURSOR_VISIBLE,
  FLAG_KEYFRAME,
  MSG_FRAME,
  SEG_CLUSTER,
  SEG_NARROW,
  SEG_ONE,
  SEG_ONE_WIDE,
  SEG_SPACER,
  SEG_WIDE,
  Writer,
} from '../../../../shared/cellwire';
import type { CellTarget, VtTerminal } from './vt';

/**
 * One terminal's screen as cells, shared by every client that draws it. Each
 * row carries the generation it was last read in, so each client's encoder
 * can tell which rows changed since it last looked without the screen
 * keeping one dirty mark per client.
 */
export class CellScreen implements CellTarget {
  cols = 0;
  rows = 0;
  cp = new Uint32Array(0);
  fg = new Uint32Array(0);
  bg = new Uint32Array(0);
  attrs = new Uint8Array(0);
  wd = new Uint8Array(0);
  clusters = new Map<number, string>();
  gen = new Uint32Array(0);
  cursor = { x: 0, y: 0, visible: false };
  altScreen = false;
  bracketedPaste = false;
  history = 0;
  private generation = 1;

  constructor(private readonly term: VtTerminal) {}

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    const n = cols * rows;
    this.cp = new Uint32Array(n);
    this.fg = new Uint32Array(n);
    this.bg = new Uint32Array(n);
    this.attrs = new Uint8Array(n);
    this.wd = new Uint8Array(n).fill(1);
    this.clusters.clear();
    this.gen = new Uint32Array(rows);
  }

  touched(y: number): void {
    this.gen[y] = this.generation;
  }

  /** Brings the cells up to date with the terminal. */
  sync(): void {
    this.generation++;
    this.term.readCells(this);
    this.cursor = this.term.cursor();
    this.altScreen = this.term.altScreen;
    this.bracketedPaste = this.term.bracketedPaste;
    this.history = this.term.historyRows;
  }
}

/** A style table past this size is dropped at the next keyframe, so it cannot grow without end. */
const MAX_STYLES = 4096;
/** Unchanged cells between two changed ones that are cheaper to resend than to start a new run for. */
const RUN_GAP = 3;
const UNKNOWN = 0xffffffff;

class StyleTable {
  private ids = new Map<number, number[]>();
  readonly styles: Array<{ fg: number; bg: number; attrs: number }> = [];
  private pending: number[] = [];

  constructor() {
    this.reset();
  }

  reset(): void {
    this.ids.clear();
    this.styles.length = 0;
    this.pending = [];
    this.idOf(0, 0, 0);
  }

  get size(): number {
    return this.styles.length;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  idOf(fg: number, bg: number, attrs: number): number {
    // Colors are below 2^25, so fg and bg fit one number exactly.
    const key = fg * 0x2000000 + bg;
    let byAttrs = this.ids.get(key);
    if (!byAttrs) {
      byAttrs = [];
      this.ids.set(key, byAttrs);
    }
    let id = byAttrs[attrs];
    if (id === undefined) {
      id = this.styles.length;
      this.styles.push({ fg, bg, attrs });
      byAttrs[attrs] = id;
      this.pending.push(id);
    }
    return id;
  }

  writeNew(w: Writer): void {
    w.varint(this.pending.length);
    for (const id of this.pending) {
      const s = this.styles[id];
      w.varint(id);
      w.varint(s.fg);
      w.varint(s.bg);
      w.u8(s.attrs);
    }
    this.pending = [];
  }
}

/**
 * One client's view of one block: what it was last sent, and the frames that
 * bring it to what a screen holds now. A frame carries only cells that differ
 * from what the client has, so output between two frames is never sent, only
 * its result.
 */
export class CellEncoder {
  private st = new Uint32Array(0);
  private shadowCp = new Uint32Array(0);
  private shadowSt = new Uint32Array(0);
  private shadowWd = new Uint8Array(0);
  private shadowClusters = new Map<number, string>();
  private seen = new Uint32Array(0);
  private source: CellScreen | null = null;
  private styles = new StyleTable();
  private out = new Writer(16384);
  private runs = new Writer(8192);
  private seg = new Writer(1024);
  private segs = new Writer(8192);
  private cols = 0;
  private rows = 0;
  private seq = 0;
  private last = { cx: -1, cy: -1, flags: -1, history: -1, offset: -1 };

  /**
   * The next frame from `screen` (already synced), or null when the client has
   * all of it. `keyframe` sends the whole screen, as a client that has nothing
   * or lost track needs.
   */
  encode(screen: CellScreen, offset: number, keyframe: boolean): Uint8Array | null {
    const { cols, rows } = screen;
    const key = keyframe || this.seq === 0 || cols !== this.cols || rows !== this.rows || this.styles.size > MAX_STYLES;
    if (cols !== this.cols || rows !== this.rows) this.size(cols, rows);
    const switched = screen !== this.source;
    this.source = screen;
    if (key) {
      this.styles.reset();
      this.shadowCp.fill(UNKNOWN);
      this.shadowClusters.clear();
    }

    const check = new Uint8Array(rows);
    let checking = 0;
    for (let y = 0; y < rows; y++) {
      if (key || switched || screen.gen[y] !== this.seen[y]) {
        check[y] = 1;
        checking++;
        this.seen[y] = screen.gen[y];
        this.resolveRow(screen, y);
      }
    }

    let scroll = 0;
    if (!key && checking >= rows / 2) {
      scroll = this.detectScroll(screen, check);
      if (scroll > 0) {
        this.shiftShadow(scroll);
        check.fill(1);
      }
    }

    const cursor = screen.cursor;
    const flags =
      (cursor.visible ? FLAG_CURSOR_VISIBLE : 0) |
      (screen.altScreen ? FLAG_ALT_SCREEN : 0) |
      (screen.bracketedPaste ? FLAG_BRACKETED_PASTE : 0);

    const runs = this.runs;
    runs.reset();
    let nRuns = 0;
    for (let y = 0; y < rows; y++) if (check[y]) nRuns += this.diffRow(screen, y, runs);
    const newStyles = this.styles.pendingCount;
    const same =
      !key &&
      nRuns === 0 &&
      newStyles === 0 &&
      scroll === 0 &&
      cursor.x === this.last.cx &&
      cursor.y === this.last.cy &&
      flags === this.last.flags &&
      screen.history === this.last.history &&
      offset === this.last.offset;
    if (same) return null;

    this.seq++;
    this.last = { cx: cursor.x, cy: cursor.y, flags, history: screen.history, offset };
    const w = this.out;
    w.reset();
    w.u8(MSG_FRAME);
    w.u8(flags | (key ? FLAG_KEYFRAME : 0));
    w.u32(this.seq);
    w.u16(cols);
    w.u16(rows);
    w.u16(cursor.x);
    w.u16(cursor.y);
    w.u32(screen.history);
    w.u32(offset);
    this.styles.writeNew(w);
    w.varint(scroll);
    w.varint(nRuns);
    w.append(runs.written());
    return w.written().slice();
  }

  private size(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    const n = cols * rows;
    this.st = new Uint32Array(n);
    this.shadowCp = new Uint32Array(n);
    this.shadowSt = new Uint32Array(n);
    this.shadowWd = new Uint8Array(n);
    this.shadowClusters.clear();
    this.seen = new Uint32Array(rows);
  }

  private resolveRow(screen: CellScreen, y: number): void {
    const a = y * this.cols;
    for (let i = a; i < a + this.cols; i++) {
      this.st[i] = this.styles.idOf(screen.fg[i], screen.bg[i], screen.attrs[i]);
    }
  }

  private rowHash(cp: Uint32Array, st: Uint32Array, y: number): number {
    let h = 0x811c9dc5;
    const a = y * this.cols;
    for (let i = a; i < a + this.cols; i++) {
      h = Math.imul(h ^ cp[i], 0x01000193);
      h = Math.imul(h ^ st[i], 0x01000193);
    }
    return h >>> 0;
  }

  /**
   * How many rows the screen moved up since the shadow, if that explains most
   * of it: the client then shifts what it has and only the new rows are sent.
   * A wrong guess costs bytes, never correctness, because every row is diffed
   * against the shifted shadow afterwards.
   */
  private detectScroll(screen: CellScreen, check: Uint8Array): number {
    const { rows } = this;
    for (let y = 0; y < rows; y++) if (!check[y]) this.resolveRow(screen, y);
    const cur = new Uint32Array(rows);
    const old = new Uint32Array(rows);
    for (let y = 0; y < rows; y++) {
      cur[y] = this.rowHash(screen.cp, this.st, y);
      old[y] = this.rowHash(this.shadowCp, this.shadowSt, y);
    }
    let still = 0;
    for (let y = 0; y < rows; y++) if (cur[y] === old[y]) still++;
    let best = 0;
    let bestMatches = still;
    for (let n = 1; n < rows; n++) {
      let m = 0;
      for (let y = 0; y + n < rows; y++) if (cur[y] === old[y + n]) m++;
      if (m > bestMatches && m >= 3) {
        best = n;
        bestMatches = m;
      }
    }
    return best;
  }

  private shiftShadow(n: number): void {
    const { cols, rows } = this;
    this.shadowCp.copyWithin(0, n * cols);
    this.shadowSt.copyWithin(0, n * cols);
    this.shadowWd.copyWithin(0, n * cols);
    this.shadowCp.fill(0, (rows - n) * cols);
    this.shadowSt.fill(0, (rows - n) * cols);
    this.shadowWd.fill(1, (rows - n) * cols);
    const moved = new Map<number, string>();
    for (const [i, s] of this.shadowClusters) if (i >= n * cols) moved.set(i - n * cols, s);
    this.shadowClusters = moved;
  }

  /** Writes the runs of changed cells in row y, updating the shadow. Returns how many. */
  private diffRow(screen: CellScreen, y: number, out: Writer): number {
    const { cols, st, shadowCp, shadowSt, shadowWd } = this;
    const a = y * cols;
    const changed = (i: number) =>
      screen.cp[i] !== shadowCp[i] ||
      st[i] !== shadowSt[i] ||
      screen.wd[i] !== shadowWd[i] ||
      screen.clusters.get(i) !== this.shadowClusters.get(i);
    let runs = 0;
    let x = 0;
    while (x < cols) {
      if (!changed(a + x)) {
        x++;
        continue;
      }
      let end = x + 1;
      let gap = 0;
      for (let k = x + 1; k < cols; k++) {
        if (changed(a + k)) {
          end = k + 1;
          gap = 0;
        } else if (++gap > RUN_GAP) break;
      }
      out.varint(y);
      out.varint(x);
      x = this.writeCells(screen, out, a + x, a + end) - a;
      runs++;
    }
    return runs;
  }

  /**
   * Writes cells [from, to) as segments, updating the shadow. A wide
   * character's right half goes with it even past `to`, so a run never splits
   * one. Returns the index after the last cell written.
   */
  private writeCells(screen: CellScreen, out: Writer, from: number, to: number): number {
    const { st } = this;
    const { cp, wd, clusters } = screen;
    const seg = this.seg;
    const segs = this.segs;
    segs.reset();
    let n = 0;
    let i = from;
    const rowEnd = from - (from % this.cols) + this.cols;
    const take = (k: number) => {
      this.shadowCp[k] = cp[k];
      this.shadowSt[k] = st[k];
      this.shadowWd[k] = wd[k];
      const c = clusters.get(k);
      if (c) this.shadowClusters.set(k, c);
      else this.shadowClusters.delete(k);
    };
    const spacerAfter = (k: number) => k + 1 < rowEnd && wd[k + 1] === 0;
    while (i < to) {
      const style = st[i];
      const cluster = clusters.get(i);
      seg.reset();
      if (cluster) {
        const w = wd[i] === 2 ? 2 : 1;
        for (const ch of cluster) seg.utf8(ch.codePointAt(0) ?? 0);
        segs.varint(style * 8 + SEG_CLUSTER);
        segs.varint(w);
        segs.varint(seg.pos);
        segs.append(seg.written());
        take(i++);
        if (w === 2 && spacerAfter(i - 1)) take(i++);
      } else if (wd[i] === 0) {
        let k = 0;
        while (i < to && wd[i] === 0 && st[i] === style) {
          take(i++);
          k++;
        }
        segs.varint(style * 8 + SEG_SPACER);
        segs.varint(k);
      } else if (wd[i] === 2) {
        const first = i;
        while (i < to && wd[i] === 2 && st[i] === style && !clusters.has(i)) {
          seg.utf8(cp[i]);
          take(i++);
          if (spacerAfter(i - 1)) take(i++);
          else break;
        }
        if (i - first <= 2) {
          segs.varint(style * 8 + SEG_ONE_WIDE);
          segs.varint(cp[first]);
        } else {
          segs.varint(style * 8 + SEG_WIDE);
          segs.varint(seg.pos);
          segs.append(seg.written());
        }
      } else {
        const first = i;
        while (i < to && wd[i] === 1 && st[i] === style && !clusters.has(i)) {
          seg.utf8(cp[i]);
          take(i++);
        }
        if (i - first === 1) {
          segs.varint(style * 8 + SEG_ONE);
          segs.varint(cp[first]);
        } else {
          segs.varint(style * 8 + SEG_NARROW);
          segs.varint(seg.pos);
          segs.append(seg.written());
        }
      }
      n++;
    }
    out.varint(n);
    out.append(segs.written());
    return i;
  }
}
