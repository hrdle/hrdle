import {
  FLAG_ALT_SCREEN,
  FLAG_BRACKETED_PASTE,
  FLAG_CURSOR_VISIBLE,
  FLAG_KEYFRAME,
  FLAG_MOUSE_TRACKING,
  MSG_FRAME,
  MSG_HISTORY,
  SEG_CLUSTER,
  SEG_NARROW,
  SEG_ONE,
  SEG_ONE_WIDE,
  SEG_SPACER,
  SEG_WIDE,
  StyleTable,
  Writer,
} from '../protocol';
import { allocCells, type ScreenCells, type ScreenSource } from './source';

/** A style table past this size is dropped at the next keyframe, so it cannot grow without end. */
const MAX_STYLES = 4096;
/** Unchanged cells between two changed ones that are cheaper to resend than to start a new run for. */
const RUN_GAP = 3;
const UNKNOWN = 0xffffffff;

/**
 * Turns a screen into FRAME messages carrying only what changed since the
 * last one it produced. It keeps a shadow of what the client was sent, so a
 * frame is correct whatever happened in between: output between two frames
 * is never sent, only its result.
 */
export class ScreenEncoder {
  private cur: ScreenCells;
  private curSt: Uint32Array;
  private curClusters = new Map<number, string>();
  private shadowCp: Uint32Array;
  private shadowSt: Uint32Array;
  private shadowWd: Uint8Array;
  private shadowClusters = new Map<number, string>();
  private styles: StyleTable;
  private w = new Writer(16384);
  private seg = new Writer(1024);
  private segs = new Writer(8192);
  private hist: ScreenCells;
  private cols = 0;
  private rows = 0;
  private seq = 0;
  private sentOnce = false;
  private last = { cx: -1, cy: -1, flags: -1, hist: -1, fg: -1, bg: -1 };

  constructor(private readonly source: ScreenSource) {
    const { fg, bg } = source.defaultColors();
    this.styles = new StyleTable(fg, bg);
    this.cur = allocCells(0);
    this.curSt = new Uint32Array(0);
    this.shadowCp = new Uint32Array(0);
    this.shadowSt = new Uint32Array(0);
    this.shadowWd = new Uint8Array(0);
    this.hist = allocCells(0);
  }

  private size(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    const n = cols * rows;
    this.cur = allocCells(n);
    this.curSt = new Uint32Array(n);
    this.shadowCp = new Uint32Array(n);
    this.shadowSt = new Uint32Array(n);
    this.shadowWd = new Uint8Array(n);
  }

  /**
   * The next frame, or null when the client already has everything. `keyframe`
   * forces a whole screen, as a new or reconnecting client needs.
   */
  encode(keyframe = false): Uint8Array | null {
    const src = this.source;
    const { full } = src.sync();
    const cols = src.cols;
    const rows = src.rows;
    const colors = src.defaultColors();
    const key =
      keyframe ||
      !this.sentOnce ||
      cols !== this.cols ||
      rows !== this.rows ||
      colors.fg !== this.last.fg ||
      colors.bg !== this.last.bg ||
      this.styles.size > MAX_STYLES;
    if (cols !== this.cols || rows !== this.rows) this.size(cols, rows);
    if (key) {
      this.styles.reset(colors.fg, colors.bg);
      this.shadowCp.fill(UNKNOWN);
      this.shadowClusters.clear();
    }

    const check = new Uint8Array(rows);
    let checking = 0;
    for (let y = 0; y < rows; y++) {
      if (key || full || src.isRowDirty(y)) {
        check[y] = 1;
        checking++;
      }
    }

    if (checking > 0) {
      src.readCells(this.cur);
      for (let y = 0; y < rows; y++) if (check[y]) this.resolveRow(y);
    }

    let scroll = 0;
    if (!key && checking >= rows / 2) {
      scroll = this.detectScroll(check);
      if (scroll > 0) {
        this.shiftShadow(scroll);
        for (let y = 0; y < rows; y++) {
          if (!check[y]) this.resolveRow(y);
          check[y] = 1;
        }
      }
    }

    const cursor = src.cursor();
    const modes = src.modes();
    const hist = src.historyLength();
    const flags =
      (key ? FLAG_KEYFRAME : 0) |
      (cursor.visible ? FLAG_CURSOR_VISIBLE : 0) |
      (modes.altScreen ? FLAG_ALT_SCREEN : 0) |
      (modes.bracketedPaste ? FLAG_BRACKETED_PASTE : 0) |
      (modes.mouseTracking ? FLAG_MOUSE_TRACKING : 0);

    const w = this.w;
    w.reset();
    w.u8(MSG_FRAME);
    w.u8(flags);
    w.u32(this.seq + 1);
    w.u16(cols);
    w.u16(rows);
    w.u16(cursor.x);
    w.u16(cursor.y);
    w.u32(hist);
    w.u24(colors.fg);
    w.u24(colors.bg);
    // Runs are written to a second writer, because the styles they use have
    // to go out ahead of them and are only known once the runs are made.
    const runs = new Writer(8192);
    let nRuns = 0;
    for (let y = 0; y < rows; y++) if (check[y]) nRuns += this.diffRow(y, runs);
    const newStyles = this.styles.pendingCount;
    this.styles.writeNew(w);
    w.varint(scroll);
    w.varint(nRuns);
    const body = runs.bytes();

    src.markClean();
    const same =
      !key &&
      nRuns === 0 &&
      newStyles === 0 &&
      scroll === 0 &&
      cursor.x === this.last.cx &&
      cursor.y === this.last.cy &&
      (flags & ~FLAG_KEYFRAME) === this.last.flags &&
      hist === this.last.hist;
    if (same) return null;

    this.seq++;
    this.sentOnce = true;
    this.last = { cx: cursor.x, cy: cursor.y, flags: flags & ~FLAG_KEYFRAME, hist, fg: colors.fg, bg: colors.bg };
    const head = w.bytes();
    const out = new Uint8Array(head.length + body.length);
    out.set(head);
    out.set(body, head.length);
    return out;
  }

  /** Fills the style ids and clusters of one row of `cur`. */
  private resolveRow(y: number): void {
    const { cur, curSt, cols } = this;
    const a = y * cols;
    for (let i = a; i < a + cols; i++) {
      curSt[i] = this.styles.idOf(cur.fg[i], cur.bg[i], cur.attrs[i]);
      if (cur.graphemeLen[i] > 0) {
        const cps = this.source.cluster(y, i - a);
        this.curClusters.set(i, String.fromCodePoint(...(cps.length ? cps : [cur.cp[i]])));
      } else {
        this.curClusters.delete(i);
      }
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
   * of it: then the client shifts what it has and only the new rows are sent.
   * Wrong guesses cost bytes, never correctness, since every row is diffed
   * against the shifted shadow afterwards.
   */
  private detectScroll(check: Uint8Array): number {
    const { rows } = this;
    for (let y = 0; y < rows; y++) if (!check[y]) this.resolveRow(y);
    const cur = new Uint32Array(rows);
    const old = new Uint32Array(rows);
    for (let y = 0; y < rows; y++) {
      cur[y] = this.rowHash(this.cur.cp, this.curSt, y);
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
  private diffRow(y: number, out: Writer): number {
    const { cols, cur, curSt, shadowCp, shadowSt, shadowWd } = this;
    const a = y * cols;
    const changed = (i: number) =>
      cur.cp[i] !== shadowCp[i] ||
      curSt[i] !== shadowSt[i] ||
      cur.width[i] !== shadowWd[i] ||
      this.curClusters.get(i) !== this.shadowClusters.get(i);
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
      x = this.writeCells(out, a + x, a + end) - a;
      runs++;
    }
    return runs;
  }

  /**
   * Writes cells [from, to) as segments, updating the shadow. A wide
   * character's right half is written with it even when it lies past `to`, so
   * a run never splits one. Returns the index after the last cell written.
   */
  private writeCells(out: Writer, from: number, to: number): number {
    const { cur, curSt } = this;
    const seg = this.seg;
    const segs = this.segs;
    segs.reset();
    let n = 0;
    let i = from;
    const rowEnd = from - (from % this.cols) + this.cols;
    const take = (k: number) => {
      this.shadowCp[k] = cur.cp[k];
      this.shadowSt[k] = curSt[k];
      this.shadowWd[k] = cur.width[k];
      const c = this.curClusters.get(k);
      if (c) this.shadowClusters.set(k, c);
      else this.shadowClusters.delete(k);
    };
    const spacerAfter = (k: number) => k + 1 < rowEnd && cur.width[k + 1] === 0;
    while (i < to) {
      const st = curSt[i];
      const cluster = this.curClusters.get(i);
      seg.reset();
      if (cluster) {
        const w = cur.width[i] === 2 ? 2 : 1;
        for (const ch of cluster) seg.utf8(ch.codePointAt(0) ?? 0);
        segs.varint(st * 8 + SEG_CLUSTER);
        segs.varint(w);
        segs.varint(seg.pos);
        segs.append(seg.written());
        take(i++);
        if (w === 2 && spacerAfter(i - 1)) take(i++);
      } else if (cur.width[i] === 0) {
        let k = 0;
        while (i < to && cur.width[i] === 0 && curSt[i] === st) {
          take(i++);
          k++;
        }
        segs.varint(st * 8 + SEG_SPACER);
        segs.varint(k);
      } else if (cur.width[i] === 2) {
        const first = i;
        while (i < to && cur.width[i] === 2 && curSt[i] === st && !this.curClusters.has(i)) {
          seg.utf8(cur.cp[i]);
          take(i++);
          if (spacerAfter(i - 1)) take(i++);
          else break;
        }
        if (i - first <= 2) {
          segs.varint(st * 8 + SEG_ONE_WIDE);
          segs.varint(cur.cp[first]);
        } else {
          segs.varint(st * 8 + SEG_WIDE);
          segs.varint(seg.pos);
          segs.append(seg.written());
        }
      } else {
        const first = i;
        while (i < to && cur.width[i] === 1 && curSt[i] === st && !this.curClusters.has(i)) {
          seg.utf8(cur.cp[i]);
          take(i++);
        }
        if (i - first === 1) {
          segs.varint(st * 8 + SEG_ONE);
          segs.varint(cur.cp[first]);
        } else {
          segs.varint(st * 8 + SEG_NARROW);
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

  /** A HISTORY message with scrollback rows [start, start+count). */
  encodeHistory(requestId: number, start: number, count: number): Uint8Array {
    const src = this.source;
    const cols = src.cols;
    if (this.hist.cp.length < cols) this.hist = allocCells(cols);
    const total = src.historyLength();
    const from = Math.max(0, Math.min(start, total));
    const n = Math.max(0, Math.min(count, total - from, 0xffff));
    const body = new Writer(n * cols * 2 + 64);
    for (let r = 0; r < n; r++) {
      const got = src.readHistoryRow(from + r, this.hist);
      const h = this.hist;
      const segs: Array<{ head: number; bytes?: Uint8Array; count?: number }> = [];
      let i = 0;
      while (i < got) {
        const st = this.styles.idOf(h.fg[i], h.bg[i], h.attrs[i]);
        const wd = h.width[i];
        const seg = new Writer(256);
        if (wd === 0) {
          let k = 0;
          while (i < got && h.width[i] === 0) {
            i++;
            k++;
          }
          segs.push({ head: st * 8 + SEG_SPACER, count: k });
          continue;
        }
        const kind = wd === 2 ? SEG_WIDE : SEG_NARROW;
        while (i < got && h.width[i] === wd && this.styles.idOf(h.fg[i], h.bg[i], h.attrs[i]) === st) {
          seg.utf8(h.cp[i]);
          i++;
          if (wd === 2 && i < got && h.width[i] === 0) i++;
        }
        segs.push({ head: st * 8 + kind, bytes: seg.bytes() });
      }
      body.varint(segs.length);
      for (const sg of segs) {
        body.varint(sg.head);
        if (sg.bytes) {
          body.varint(sg.bytes.length);
          body.append(sg.bytes);
        } else body.varint(sg.count ?? 0);
      }
    }
    const w = new Writer(64);
    w.u8(MSG_HISTORY);
    w.u32(requestId);
    w.u32(from);
    w.u16(n);
    w.u16(cols);
    this.styles.writeNew(w);
    const head = w.bytes();
    const b = body.bytes();
    const out = new Uint8Array(head.length + b.length);
    out.set(head);
    out.set(b, head.length);
    return out;
  }
}
