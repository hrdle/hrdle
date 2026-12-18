/**
 * The wire format. Binary messages go from the server to the client; the
 * client answers with small JSON messages (`ClientMessage`).
 *
 * FRAME (type 1)
 *   u8   type = 1
 *   u8   flags            FLAG_*
 *   u32  seq
 *   u16  cols, u16 rows
 *   u16  cursorX, u16 cursorY
 *   u32  historyLength    rows of scrollback the server holds above the screen
 *   u24  defaultFg, u24 defaultBg
 *   styles               new entries of the style table (see below)
 *   varint scroll         move the screen up this many rows first (delta only)
 *   varint runs, then each run: varint row, varint col, cells
 *
 * HISTORY (type 2), the answer to a `history` request
 *   u8   type = 2
 *   u32  requestId
 *   u32  start            index of the first row, 0 being the oldest held
 *   u16  count, u16 cols
 *   styles
 *   count rows, each: cells (starting at column 0)
 *
 * styles: varint n, then n times: varint id, u24 fg, u24 bg, u8 attrs.
 * The table lives for the connection and is cleared by every keyframe, where
 * id 0 is always the default colors with no attributes.
 *
 * cells: varint segments, then each segment: varint head = styleId * 8 + kind,
 * and by kind
 *   0 NARROW   varint bytes, UTF-8; each codepoint is one cell
 *   1 WIDE     varint bytes, UTF-8; each codepoint is two cells, the second
 *              the right half of a wide character
 *   2 CLUSTER  varint width (1 or 2), varint bytes, UTF-8 of one grapheme
 *              cluster in one cell (plus a right half when the width is 2)
 *   3 SPACER   varint count of right halves on their own
 *   4 ONE      varint codepoint: one narrow cell. A screen whose every cell
 *              has its own color is all single cells, and the length a run
 *              carries would be a third of it
 *   5 ONE_WIDE varint codepoint: one wide character
 * An empty cell is U+0000. Text is sent as text because that is what most
 * cells are: an ASCII cell costs one byte, as it does in the program's own
 * output.
 */

export const MSG_FRAME = 1;
export const MSG_HISTORY = 2;

export const FLAG_KEYFRAME = 1;
export const FLAG_CURSOR_VISIBLE = 2;
export const FLAG_ALT_SCREEN = 4;
export const FLAG_BRACKETED_PASTE = 8;
export const FLAG_MOUSE_TRACKING = 16;

export const ATTR_BOLD = 1;
export const ATTR_ITALIC = 2;
export const ATTR_UNDERLINE = 4;
export const ATTR_STRIKE = 8;
export const ATTR_INVERSE = 16;
export const ATTR_INVISIBLE = 32;
export const ATTR_BLINK = 64;
export const ATTR_FAINT = 128;

export const SEG_NARROW = 0;
export const SEG_WIDE = 1;
export const SEG_CLUSTER = 2;
export const SEG_SPACER = 3;
export const SEG_ONE = 4;
export const SEG_ONE_WIDE = 5;

export const WIDTH_SPACER = 0;
export const WIDTH_NARROW = 1;
export const WIDTH_WIDE = 2;
export const WIDTH_CLUSTER = 3;

export type ClientMessage =
  | { t: 'ack'; seq: number }
  | { t: 'keyframe' }
  | { t: 'history'; id: number; start: number; count: number }
  | { t: 'input'; data: string }
  | { t: 'resize'; cols: number; rows: number };

export class Writer {
  private buf: Uint8Array;
  private view: DataView;
  pos = 0;

  constructor(initial = 4096) {
    this.buf = new Uint8Array(initial);
    this.view = new DataView(this.buf.buffer);
  }

  reset(): void {
    this.pos = 0;
  }

  private need(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(v: number): void {
    this.need(1);
    this.buf[this.pos++] = v;
  }

  u16(v: number): void {
    this.need(2);
    this.view.setUint16(this.pos, v, true);
    this.pos += 2;
  }

  u24(v: number): void {
    this.need(3);
    this.buf[this.pos++] = v & 0xff;
    this.buf[this.pos++] = (v >>> 8) & 0xff;
    this.buf[this.pos++] = (v >>> 16) & 0xff;
  }

  u32(v: number): void {
    this.need(4);
    this.view.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }

  /** Unsigned LEB128, for values up to 2^53. */
  varint(v: number): void {
    this.need(8);
    while (v >= 0x80) {
      this.buf[this.pos++] = (v % 0x80) | 0x80;
      v = Math.floor(v / 0x80);
    }
    this.buf[this.pos++] = v;
  }

  /** Room reserved now and filled in later, for counts known only at the end. */
  placeholderU16(): number {
    const at = this.pos;
    this.u16(0);
    return at;
  }

  patchU16(at: number, v: number): void {
    this.view.setUint16(at, v, true);
  }

  bytes(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }

  /** The written bytes without copying; valid until the next write. */
  written(): Uint8Array {
    return this.buf.subarray(0, this.pos);
  }

  append(b: Uint8Array): void {
    this.need(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
  }

  /** One codepoint as UTF-8. */
  utf8(cp: number): void {
    this.need(4);
    const b = this.buf;
    if (cp < 0x80) b[this.pos++] = cp;
    else if (cp < 0x800) {
      b[this.pos++] = 0xc0 | (cp >> 6);
      b[this.pos++] = 0x80 | (cp & 0x3f);
    } else if (cp < 0x10000) {
      b[this.pos++] = 0xe0 | (cp >> 12);
      b[this.pos++] = 0x80 | ((cp >> 6) & 0x3f);
      b[this.pos++] = 0x80 | (cp & 0x3f);
    } else {
      b[this.pos++] = 0xf0 | (cp >> 18);
      b[this.pos++] = 0x80 | ((cp >> 12) & 0x3f);
      b[this.pos++] = 0x80 | ((cp >> 6) & 0x3f);
      b[this.pos++] = 0x80 | (cp & 0x3f);
    }
  }
}

export class Reader {
  pos = 0;
  private view: DataView;

  constructor(readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get done(): boolean {
    return this.pos >= this.buf.length;
  }

  u8(): number {
    return this.buf[this.pos++];
  }

  u16(): number {
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u24(): number {
    const v = this.buf[this.pos] | (this.buf[this.pos + 1] << 8) | (this.buf[this.pos + 2] << 16);
    this.pos += 3;
    return v;
  }

  u32(): number {
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  /** The next n bytes, without copying. */
  take(n: number): Uint8Array {
    const v = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }

  varint(): number {
    let result = 0;
    let mul = 1;
    for (;;) {
      const b = this.buf[this.pos++];
      result += (b & 0x7f) * mul;
      if (b < 0x80) return result;
      mul *= 0x80;
    }
  }
}

export interface Style {
  fg: number;
  bg: number;
  attrs: number;
}

/** Packs fg, bg and attrs into one key. 24 + 24 + 8 bits exceeds 2^53, so attrs go in a second level. */
export class StyleTable {
  private ids = new Map<number, number[]>();
  readonly styles: Style[] = [];
  /** Styles added since the last `takeNew`, to be sent with the next message. */
  private pending: number[] = [];

  constructor(defaultFg: number, defaultBg: number) {
    this.reset(defaultFg, defaultBg);
  }

  reset(defaultFg: number, defaultBg: number): void {
    this.ids.clear();
    this.styles.length = 0;
    this.pending = [];
    this.idOf(defaultFg, defaultBg, 0);
  }

  get size(): number {
    return this.styles.length;
  }

  idOf(fg: number, bg: number, attrs: number): number {
    const key = fg * 0x1000000 + bg;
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

  get pendingCount(): number {
    return this.pending.length;
  }

  writeNew(w: Writer): void {
    w.varint(this.pending.length);
    for (const id of this.pending) {
      const s = this.styles[id];
      w.varint(id);
      w.u24(s.fg);
      w.u24(s.bg);
      w.u8(s.attrs);
    }
    this.pending = [];
  }
}

export function readStyles(r: Reader, into: Style[]): void {
  const n = r.varint();
  for (let i = 0; i < n; i++) {
    const id = r.varint();
    into[id] = { fg: r.u24(), bg: r.u24(), attrs: r.u8() };
  }
}
