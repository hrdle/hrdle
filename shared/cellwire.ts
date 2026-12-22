/**
 * The cell wire format: a terminal screen sent as the cells that changed since
 * the last frame a client acknowledged, so the page draws cells and parses no
 * terminal output. The server builds frames from the screen it keeps for each
 * block (libghostty-vt); the page applies them to a grid and draws that.
 *
 * Over /ws/mux a frame is a binary message: u16 slot, then the frame. A slot
 * names one block of one session on that connection and is announced by a
 * `cells-slot` JSON message before its first frame.
 *
 * FRAME (type 1), little-endian
 *   u8   type = 1
 *   u8   flags            FLAG_*
 *   u32  seq
 *   u16  cols, u16 rows
 *   u16  cursorX, u16 cursorY
 *   u32  history          rows of scrollback above the screen
 *   u32  offset           rows this view is scrolled up from the live edge
 *   styles               new entries of the style table
 *   varint scroll         move the grid up this many rows first (delta only)
 *   varint runs, then each run: varint row, varint col, cells
 *
 * styles: varint n, then n times: varint id, varint fg, varint bg, u8 attrs.
 * A color is COLOR_DEFAULT, a palette index plus 1, or COLOR_RGB + 0xRRGGBB,
 * so the page resolves default and palette colors with its own theme. The
 * table lives for the connection's view of the block and is cleared by every
 * keyframe, where id 0 is the default colors with no attributes.
 *
 * cells: varint segments, then each segment: varint head = styleId * 8 + kind,
 * and by kind
 *   0 NARROW   varint bytes, UTF-8; each codepoint is one cell
 *   1 WIDE     varint bytes, UTF-8; each codepoint is two cells, the second
 *              the right half of a wide character
 *   2 CLUSTER  varint width (1 or 2), varint bytes, UTF-8 of one grapheme
 *              cluster in one cell (plus a right half when the width is 2)
 *   3 SPACER   varint count of right halves on their own
 *   4 ONE      varint codepoint: one narrow cell
 *   5 ONE_WIDE varint codepoint: one wide character
 * An empty cell is U+0000. An ASCII cell costs one byte, as it does in the
 * program's own output.
 */

export const MSG_FRAME = 1;

export const FLAG_KEYFRAME = 1;
export const FLAG_CURSOR_VISIBLE = 2;
export const FLAG_ALT_SCREEN = 4;
export const FLAG_BRACKETED_PASTE = 8;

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

/** Cell widths as a grid holds them. */
export const WIDTH_SPACER = 0;
export const WIDTH_NARROW = 1;
export const WIDTH_WIDE = 2;

export const COLOR_DEFAULT = 0;
export const COLOR_RGB = 0x1000000;

export const paletteColor = (index: number): number => index + 1;

/** The slot a binary /ws/mux message is for, and the frame after it. */
export function splitEnvelope(msg: Uint8Array): { slot: number; frame: Uint8Array } {
  return { slot: msg[0] | (msg[1] << 8), frame: msg.subarray(2) };
}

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

  /** The written bytes without copying; valid until the next write. */
  written(): Uint8Array {
    return this.buf.subarray(0, this.pos);
  }

  append(b: Uint8Array): void {
    this.need(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
  }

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

/**
 * Reads what a Writer wrote. Every read past the end throws, and so does a
 * count larger than what is left could hold: a frame cut short or of another
 * shape has to be told apart from a screen, and one that only read on as
 * undefined would keep the page in its loops for good.
 */
export class Reader {
  pos = 0;
  private view: DataView;

  constructor(readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  private short(): never {
    throw new RangeError(`cellwire: the frame ends early, at ${this.pos} of ${this.buf.length} bytes`);
  }

  u8(): number {
    if (this.pos >= this.buf.length) this.short();
    return this.buf[this.pos++];
  }

  u16(): number {
    if (this.pos + 2 > this.buf.length) this.short();
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u32(): number {
    if (this.pos + 4 > this.buf.length) this.short();
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  take(n: number): Uint8Array {
    if (n > this.buf.length - this.pos) this.short();
    const v = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }

  varint(): number {
    const { buf } = this;
    let result = 0;
    let mul = 1;
    for (;;) {
      if (this.pos >= buf.length) this.short();
      const b = buf[this.pos++];
      result += (b & 0x7f) * mul;
      if (b < 0x80) {
        if (result > Number.MAX_SAFE_INTEGER) throw new RangeError('cellwire: a number out of range');
        return result;
      }
      mul *= 0x80;
      if (mul > Number.MAX_SAFE_INTEGER) throw new RangeError('cellwire: a number out of range');
    }
  }

  /** How many things follow, each at least `bytes` long. */
  count(bytes: number): number {
    const n = this.varint();
    if (n * bytes > this.buf.length - this.pos) this.short();
    return n;
  }
}

export interface CellStyle {
  fg: number;
  bg: number;
  attrs: number;
}

export function readStyles(r: Reader, into: CellStyle[]): void {
  const n = r.count(4);
  for (let i = 0; i < n; i++) {
    const id = r.varint();
    into[id] = { fg: r.varint(), bg: r.varint(), attrs: r.u8() };
  }
}
