import {
  ATTR_BLINK,
  ATTR_BOLD,
  ATTR_FAINT,
  ATTR_INVERSE,
  ATTR_INVISIBLE,
  ATTR_ITALIC,
  ATTR_STRIKE,
  ATTR_UNDERLINE,
} from '../protocol';
import { allocCells, type ScreenCells, type ScreenSource } from './source';

/**
 * Ghostty's own libghostty-vt, built to WebAssembly from the official source
 * (`zig build -Demit-lib-vt -Dtarget=wasm32-freestanding`, see
 * scripts/build-libghostty-vt.sh), driven through its public C API.
 *
 * Layouts and enum values are read from the module's own manifest
 * (`ghostty_type_json`) rather than written down here, as the library asks of
 * WebAssembly callers: the C ABI is stable, but the bit positions inside a
 * raw cell are not covered by it.
 */

// biome-ignore lint/suspicious/noExplicitAny: wasm exports are untyped
type Exports = any;

interface Field {
  offset: number;
  size: number;
}

interface Manifest {
  library_version: string;
  types: Record<
    string,
    {
      size?: number;
      fields?: Record<string, Field>;
      values?: Record<string, number>;
      bits?: Record<string, { lsb: number; width: number; arms?: Record<string, { bits: Record<string, { lsb: number; width: number }> }> }>;
    }
  >;
}

const SUCCESS = 0;
const NO_VALUE = -4;

export interface VtOptions {
  cols: number;
  rows: number;
  /** Scrollback lines kept. */
  scrollbackLines?: number;
}

export interface RestoreOptions {
  /** Scrollback lines kept from now on. */
  scrollbackLines?: number;
  /**
   * Restore at most about this many rows of the snapshot's scrollback, the
   * newest. 0 restores the screen alone, for which the bytes up to READY are
   * enough (`SnapshotReader` reports where that is). Absent restores all.
   */
  historyRows?: number;
  /** Ask the decoder to compress history as it restores it. Has no effect in the wasm32 build. */
  compressHistory?: boolean;
}

/** A compiled libghostty-vt module; terminals are made from it. */
export class LibGhosttyVt {
  private constructor(
    private readonly module: WebAssembly.Module,
    readonly manifest: Manifest,
  ) {}

  static async load(wasm: BufferSource): Promise<LibGhosttyVt> {
    const module = await WebAssembly.compile(wasm);
    const probe = new WebAssembly.Instance(module, { env: { log: () => {} } });
    const ex = probe.exports as Exports;
    const ptr = ex.ghostty_type_json();
    const bytes = new Uint8Array((ex.memory as WebAssembly.Memory).buffer, ptr);
    const end = bytes.indexOf(0);
    const manifest = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end))) as Manifest;
    return new LibGhosttyVt(module, manifest);
  }

  get version(): string {
    return this.manifest.library_version;
  }

  /**
   * Each terminal gets an instance of its own: a terminal is then freed whole
   * by dropping its instance, and one that fails takes no other with it.
   */
  private instance(): Exports {
    return new WebAssembly.Instance(this.module, { env: { log: () => {} } }).exports;
  }

  create(opts: VtOptions): VtTerminal {
    const ex = this.instance();
    const t = new VtTerminal(ex, this.manifest);
    t.init(opts);
    return t;
  }

  /**
   * A terminal restored from a libghostty snapshot, such as the `GHOSTSNP`
   * message a Rex data connection opens with. The output that follows the
   * snapshot on that connection continues from exactly this state.
   */
  restore(snapshot: Uint8Array, opts: RestoreOptions = {}): VtTerminal {
    const ex = this.instance();
    const t = new VtTerminal(ex, this.manifest);
    t.initFromSnapshot(snapshot, opts);
    return t;
  }
}

function bitField(m: Manifest, type: string, path: string[]): { lsb: number; width: number } {
  // biome-ignore lint/suspicious/noExplicitAny: walking the manifest
  let node: any = m.types[type];
  let lsb = 0;
  for (let i = 0; i < path.length; i++) {
    const f = node.bits?.[path[i]] ?? node.arms?.[path[i]];
    if (!f) throw new Error(`libghostty manifest: ${type}.${path.join('.')} not found`);
    lsb += f.lsb ?? 0;
    node = f;
  }
  return { lsb, width: node.width };
}

export class VtTerminal implements ScreenSource {
  private term = 0;
  private rs = 0;
  private iter = 0;
  private rowCells = 0;
  private scratch = 0;
  private inPtr = 0;
  private inCap = 0;
  private cache: ScreenCells = allocCells(0);
  private clusters = new Map<number, number[]>();
  private dirtyRows = new Uint8Array(0);
  private _cols = 0;
  private _rows = 0;
  private palette = new Uint32Array(256);
  private fg = 0xffffff;
  private bg = 0;
  private cursorState = { x: 0, y: 0, visible: true };
  private readonly t: Manifest['types'];
  // Raw cell layout, from the manifest.
  private readonly cTag: { lsb: number; width: number };
  private readonly cCp: { lsb: number; width: number };
  private readonly cStyle: { lsb: number; width: number };
  private readonly cWide: { lsb: number; width: number };
  private readonly cBgIndex: { lsb: number; width: number };
  private readonly cBgR: { lsb: number; width: number };
  private readonly flagBits: Record<string, { lsb: number; width: number }>;
  private readonly v: Record<string, Record<string, number>> = {};

  constructor(
    private readonly ex: Exports,
    m: Manifest,
  ) {
    this.t = m.types;
    for (const [name, ty] of Object.entries(m.types)) if (ty.values) this.v[name] = ty.values;
    this.cTag = bitField(m, 'GhosttyCell', ['content_tag']);
    this.cCp = bitField(m, 'GhosttyCell', ['content', 'CODEPOINT', 'codepoint']);
    this.cStyle = bitField(m, 'GhosttyCell', ['style_id']);
    this.cWide = bitField(m, 'GhosttyCell', ['wide']);
    this.cBgIndex = bitField(m, 'GhosttyCell', ['content', 'BG_COLOR_PALETTE', 'index']);
    this.cBgR = bitField(m, 'GhosttyCell', ['content', 'BG_COLOR_RGB', 'r']);
    this.flagBits = {};
    for (const f of ['bold', 'italic', 'faint', 'blink', 'inverse', 'invisible', 'strikethrough', 'underline']) {
      this.flagBits[f] = bitField(m, 'GhosttyStyleFlags', [f]);
    }
  }

  private get mem(): ArrayBuffer {
    return (this.ex.memory as WebAssembly.Memory).buffer as ArrayBuffer;
  }

  private dv(): DataView {
    return new DataView(this.mem);
  }

  private val(type: string, name: string): number {
    const v = this.v[type]?.[name];
    if (v === undefined) throw new Error(`libghostty manifest: ${type}.${name} not found`);
    return v;
  }

  private field(type: string, name: string): Field {
    const f = this.t[type]?.fields?.[name];
    if (!f) throw new Error(`libghostty manifest: ${type}.${name} not found`);
    return f;
  }

  private size(type: string): number {
    return this.t[type]?.size ?? 0;
  }

  private check(r: number, what: string): void {
    if (r !== SUCCESS) throw new Error(`libghostty: ${what} failed (${r})`);
  }

  /** Calls a constructor that writes an opaque handle through an out pointer. */
  private makeHandle(fn: (out: number) => number, what: string): number {
    const out = this.ex.ghostty_wasm_alloc_opaque();
    const r = fn(out);
    const h = this.ex.ghostty_wasm_take_opaque(out);
    this.ex.ghostty_wasm_free_opaque(out);
    this.check(r, what);
    return h;
  }

  private setupCommon(opts: { scrollbackLines?: number }): void {
    const ex = this.ex;
    this.scratch = ex.ghostty_wasm_alloc(4096);
    if (opts.scrollbackLines !== undefined) {
      const dv = this.dv();
      dv.setUint32(this.scratch, opts.scrollbackLines, true);
      ex.ghostty_terminal_set(this.term, this.val('GhosttyTerminalOption', 'SCROLLBACK_MAX_LINES'), this.scratch);
    }
    this.rs = this.makeHandle((o) => ex.ghostty_render_state_new(0, o), 'render_state_new');
    this.iter = this.makeHandle((o) => ex.ghostty_render_state_row_iterator_new(0, o), 'row_iterator_new');
    this.rowCells = this.makeHandle((o) => ex.ghostty_render_state_row_cells_new(0, o), 'row_cells_new');
  }

  /** @internal */
  init(opts: VtOptions): void {
    this.term = this.makeHandle((o) => this.ex.ghostty_terminal_new(0, o, opts.cols, opts.rows), 'terminal_new');
    this.setupCommon(opts);
  }

  /** @internal */
  initFromSnapshot(snapshot: Uint8Array, opts: RestoreOptions): void {
    const ex = this.ex;
    const buf = ex.ghostty_wasm_alloc(snapshot.length);
    new Uint8Array(this.mem).set(snapshot, buf);
    const dec = this.makeHandle((o) => ex.ghostty_snapshot_decoder_new_buf(0, o, buf, snapshot.length), 'snapshot_decoder_new_buf');
    try {
      if (opts.compressHistory) {
        // GHOSTTY_SNAPSHOT_DECODER_OPT_COMPRESS_HISTORY. A long scrollback
        // restored uncompressed takes many times the memory it did in Rex.
        const flag = ex.ghostty_wasm_alloc(1);
        new Uint8Array(this.mem)[flag] = 1;
        this.check(ex.ghostty_snapshot_decoder_set(dec, 3, flag), 'snapshot_decoder_set');
        ex.ghostty_wasm_free(flag, 1);
      }
      // History pages arrive newest first, so stopping early keeps the rows
      // nearest the screen: a long scrollback restored whole can take tens of
      // megabytes, and this build cannot compress it.
      const limit = opts.historyRows ?? Number.POSITIVE_INFINITY;
      if (limit === Number.POSITIVE_INFINITY) {
        this.term = this.makeHandle((o) => ex.ghostty_snapshot_decoder_decode(dec, o), 'snapshot_decoder_decode');
      } else {
        this.term = this.makeHandle((o) => ex.ghostty_snapshot_decoder_ready(dec, o), 'snapshot_decoder_ready');
        const rows = this.val('GhosttyTerminalData', 'SCROLLBACK_ROWS');
        const out = ex.ghostty_wasm_alloc(8);
        for (;;) {
          ex.ghostty_terminal_get(this.term, rows, out);
          if (this.dv().getUint32(out, true) >= limit) break;
          const r = ex.ghostty_snapshot_decoder_next(dec);
          if (r !== SUCCESS) break;
        }
        ex.ghostty_wasm_free(out, 8);
      }
    } finally {
      ex.ghostty_snapshot_decoder_free(dec);
      ex.ghostty_wasm_free(buf, snapshot.length);
    }
    this.setupCommon(opts);
  }

  get cols(): number {
    return this._cols;
  }

  get rows(): number {
    return this._rows;
  }

  write(data: Uint8Array | string): void {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    if (bytes.length === 0) return;
    if (this.inCap < bytes.length) {
      if (this.inPtr) this.ex.ghostty_wasm_free(this.inPtr, this.inCap);
      this.inCap = Math.max(bytes.length, 65536);
      this.inPtr = this.ex.ghostty_wasm_alloc(this.inCap);
    }
    new Uint8Array(this.mem).set(bytes, this.inPtr);
    this.ex.ghostty_terminal_vt_write(this.term, this.inPtr, bytes.length);
  }

  resize(cols: number, rows: number, cellWidthPx = 8, cellHeightPx = 16): void {
    this.check(this.ex.ghostty_terminal_resize(this.term, cols, rows, cellWidthPx, cellHeightPx), 'terminal_resize');
  }

  private termGet(name: string, bytes: number): DataView {
    const r = this.ex.ghostty_terminal_get(this.term, this.val('GhosttyTerminalData', name), this.scratch);
    this.check(r, `terminal_get ${name}`);
    return new DataView(this.mem, this.scratch, bytes);
  }

  private rgb(dv: DataView, at: number): number {
    return (dv.getUint8(at) << 16) | (dv.getUint8(at + 1) << 8) | dv.getUint8(at + 2);
  }

  /** The sized struct out-parameter convention: the first u32 holds the struct's size. */
  private rsGetSized(name: string, type: string): DataView {
    const size = this.size(type);
    const dv = this.dv();
    for (let i = 0; i < size; i++) dv.setUint8(this.scratch + i, 0);
    dv.setUint32(this.scratch, size, true);
    this.check(this.ex.ghostty_render_state_get(this.rs, this.val('GhosttyRenderStateData', name), this.scratch), `render_state_get ${name}`);
    return new DataView(this.mem, this.scratch, size);
  }

  sync(): { full: boolean } {
    const ex = this.ex;
    this.check(ex.ghostty_render_state_update(this.rs, this.term), 'render_state_update');
    const cols = this.termGet('COLS', 2).getUint16(0, true);
    const rows = this.termGet('ROWS', 2).getUint16(0, true);
    let full = false;
    if (cols !== this._cols || rows !== this._rows) {
      this._cols = cols;
      this._rows = rows;
      this.cache = allocCells(cols * rows);
      this.cache.width.fill(1);
      this.clusters.clear();
      this.dirtyRows = new Uint8Array(rows);
      full = true;
    }
    const dirty = new DataView(this.mem, this.scratch, 4);
    this.check(ex.ghostty_render_state_get(this.rs, this.val('GhosttyRenderStateData', 'DIRTY'), this.scratch), 'get DIRTY');
    if (dirty.getInt32(0, true) === this.val('GhosttyRenderStateDirty', 'FULL')) full = true;

    const colors = this.rsGetSized('COLORS', 'GhosttyRenderStateColors');
    this.bg = this.rgb(colors, this.field('GhosttyRenderStateColors', 'background').offset);
    this.fg = this.rgb(colors, this.field('GhosttyRenderStateColors', 'foreground').offset);
    const pal = this.field('GhosttyRenderStateColors', 'palette').offset;
    for (let i = 0; i < 256; i++) this.palette[i] = this.rgb(colors, pal + i * 3);

    const cur = this.rsGetSized('CURSOR', 'GhosttyRenderStateCursor');
    const f = (n: string) => this.field('GhosttyRenderStateCursor', n).offset;
    const hasPos = cur.getUint8(f('viewport_has_value')) !== 0;
    this.cursorState = {
      x: hasPos ? cur.getUint16(f('viewport_x'), true) : 0,
      y: hasPos ? cur.getUint16(f('viewport_y'), true) : 0,
      visible: hasPos && cur.getUint8(f('visible')) !== 0,
    };

    // The iterator handle is filled in place by the get.
    const it = this.scratch + 64;
    this.dv().setUint32(it, this.iter, true);
    this.check(ex.ghostty_render_state_get(this.rs, this.val('GhosttyRenderStateData', 'ROW_ITERATOR'), it), 'get ROW_ITERATOR');
    this.dirtyRows.fill(0);
    const yOut = this.scratch + 72;
    if (full) {
      let y = 0;
      while (ex.ghostty_render_state_row_iterator_next(this.iter)) this.readRow(y++);
      this.dirtyRows.fill(1);
    } else {
      while (ex.ghostty_render_state_row_iterator_next_dirty(this.iter, yOut)) {
        const y = this.dv().getUint16(yOut, true);
        this.readRow(y);
        this.dirtyRows[y] = 1;
      }
    }
    return { full };
  }

  /** Decodes the iterator's current row into the cache. */
  private readRow(y: number): void {
    const ex = this.ex;
    const view = this.scratch + 80;
    this.check(ex.ghostty_render_state_row_get(this.iter, this.val('GhosttyRenderStateRowData', 'CELLS_RAW'), view), 'row CELLS_RAW');
    let dv = this.dv();
    const ptr = dv.getUint32(view, true);
    const len = Math.min(dv.getUint32(view + 4, true), this._cols);
    const c = this.cache;
    const base = y * this._cols;
    const tagGrapheme = this.val('GhosttyCellContentTag', 'CODEPOINT_GRAPHEME');
    const tagBgPal = this.val('GhosttyCellContentTag', 'BG_COLOR_PALETTE');
    const tagBgRgb = this.val('GhosttyCellContentTag', 'BG_COLOR_RGB');
    const wWide = this.val('GhosttyCellWide', 'WIDE');
    const wTail = this.val('GhosttyCellWide', 'SPACER_TAIL');
    const styles = new Map<number, { fg: number; bg: number; attrs: number }>();
    let cellsReady = false;
    const selectCell = (x: number) => {
      if (!cellsReady) {
        const p = this.scratch + 96;
        this.dv().setUint32(p, this.rowCells, true);
        this.check(ex.ghostty_render_state_row_get(this.iter, this.val('GhosttyRenderStateRowData', 'CELLS'), p), 'row CELLS');
        cellsReady = true;
      }
      this.check(ex.ghostty_render_state_row_cells_select(this.rowCells, x), 'row_cells_select');
    };
    const raw = new Uint32Array(this.mem, ptr, len * 2);
    const lo32 = (x: number) => raw[x * 2];
    const hi32 = (x: number) => raw[x * 2 + 1];
    const bits = (x: number, f: { lsb: number; width: number }) => {
      // Fields that straddle the two halves are joined with arithmetic, since
      // JS bit operators stop at 32 bits.
      const lo = lo32(x);
      const hi = hi32(x);
      const value = Math.floor(lo / 2 ** f.lsb) + hi * 2 ** (32 - f.lsb);
      return f.lsb >= 32 ? Math.floor(hi / 2 ** (f.lsb - 32)) % 2 ** f.width : value % 2 ** f.width;
    };
    for (let x = 0; x < len; x++) {
      const i = base + x;
      const tag = bits(x, this.cTag);
      const styleId = bits(x, this.cStyle);
      const wide = bits(x, this.cWide);
      let cp = 0;
      let fg = this.fg;
      let bg = this.bg;
      let attrs = 0;
      if (tag === tagBgPal) bg = this.palette[bits(x, this.cBgIndex)];
      else if (tag === tagBgRgb) {
        const r = bits(x, this.cBgR);
        const g = bits(x, { lsb: this.cBgR.lsb + 8, width: 8 });
        const b = bits(x, { lsb: this.cBgR.lsb + 16, width: 8 });
        bg = (r << 16) | (g << 8) | b;
      } else cp = bits(x, this.cCp);
      if (styleId !== 0) {
        let s = styles.get(styleId);
        if (!s) {
          selectCell(x);
          s = this.cellStyle();
          styles.set(styleId, s);
          dv = this.dv();
        }
        fg = s.fg;
        if (tag !== tagBgPal && tag !== tagBgRgb) bg = s.bg;
        attrs = s.attrs;
      }
      c.cp[i] = cp;
      c.fg[i] = fg;
      c.bg[i] = bg;
      c.attrs[i] = attrs;
      c.width[i] = wide === wWide ? 2 : wide === wTail ? 0 : 1;
      if (tag === tagGrapheme) {
        selectCell(x);
        const cps = this.cellGraphemes();
        this.clusters.set(i, cps);
        c.graphemeLen[i] = Math.max(0, cps.length - 1);
      } else {
        this.clusters.delete(i);
        c.graphemeLen[i] = 0;
      }
    }
    for (let x = len; x < this._cols; x++) {
      const i = base + x;
      c.cp[i] = 0;
      c.fg[i] = this.fg;
      c.bg[i] = this.bg;
      c.attrs[i] = 0;
      c.width[i] = 1;
      c.graphemeLen[i] = 0;
    }
  }

  /** Style and resolved colors of the selected cell. */
  private cellStyle(): { fg: number; bg: number; attrs: number } {
    const ex = this.ex;
    const out = this.scratch + 128;
    const d = this.val('GhosttyRenderStateRowCellsData', 'STYLE');
    const sz = this.size('GhosttyStyle');
    const dv0 = this.dv();
    dv0.setUint32(out, sz, true);
    this.check(ex.ghostty_render_state_row_cells_get(this.rowCells, d, out), 'cell STYLE');
    const flags = this.dv().getUint16(out + this.field('GhosttyStyle', 'flags').offset, true);
    const fb = this.flagBits;
    const has = (n: string) => Math.floor(flags / 2 ** fb[n].lsb) % 2 ** fb[n].width !== 0;
    const attrs =
      (has('bold') ? ATTR_BOLD : 0) |
      (has('italic') ? ATTR_ITALIC : 0) |
      (has('faint') ? ATTR_FAINT : 0) |
      (has('blink') ? ATTR_BLINK : 0) |
      (has('inverse') ? ATTR_INVERSE : 0) |
      (has('invisible') ? ATTR_INVISIBLE : 0) |
      (has('strikethrough') ? ATTR_STRIKE : 0) |
      (has('underline') ? ATTR_UNDERLINE : 0);
    const color = (name: string, fallback: number) => {
      const r = ex.ghostty_render_state_row_cells_get(this.rowCells, this.val('GhosttyRenderStateRowCellsData', name), out + 32);
      if (r === NO_VALUE) return fallback;
      this.check(r, `cell ${name}`);
      return this.rgb(this.dv(), out + 32);
    };
    return { fg: color('FG_COLOR', this.fg), bg: color('BG_COLOR', this.bg), attrs };
  }

  private cellGraphemes(): number[] {
    const ex = this.ex;
    const buf = this.scratch + 256;
    const cps = this.scratch + 512;
    const dv = this.dv();
    dv.setUint32(buf + this.field('GhosttyCodepointBuffer', 'ptr').offset, cps, true);
    dv.setUint32(buf + this.field('GhosttyCodepointBuffer', 'cap').offset, 32, true);
    ex.ghostty_render_state_row_cells_get(this.rowCells, this.val('GhosttyRenderStateRowCellsData', 'GRAPHEMES_BUF'), buf);
    const len = Math.min(32, this.dv().getUint32(buf + this.field('GhosttyCodepointBuffer', 'len').offset, true));
    return Array.from(new Uint32Array(this.mem, cps, len));
  }

  isRowDirty(y: number): boolean {
    return this.dirtyRows[y] === 1;
  }

  markClean(): void {
    this.ex.ghostty_render_state_clean(this.rs);
  }

  readCells(into: ScreenCells): void {
    const c = this.cache;
    into.cp.set(c.cp);
    into.fg.set(c.fg);
    into.bg.set(c.bg);
    into.attrs.set(c.attrs);
    into.width.set(c.width);
    into.graphemeLen.set(c.graphemeLen);
  }

  cluster(row: number, col: number): number[] {
    return this.clusters.get(row * this._cols + col) ?? [];
  }

  cursor(): { x: number; y: number; visible: boolean } {
    return this.cursorState;
  }

  private mode(value: number, ansi: boolean): boolean {
    const dv = this.dv();
    dv.setUint16(this.scratch, (value & 0x7fff) | (ansi ? 0x8000 : 0), true);
    dv.setUint8(this.scratch + 2, 0);
    const r = this.ex.ghostty_terminal_get(this.term, this.val('GhosttyTerminalData', 'MODE'), this.scratch);
    if (r !== SUCCESS) return false;
    return this.dv().getUint8(this.scratch + this.field('GhosttyTerminalModeConfig', 'value').offset) !== 0;
  }

  modes(): { altScreen: boolean; bracketedPaste: boolean; mouseTracking: boolean } {
    const screen = this.termGet('ACTIVE_SCREEN', 4).getInt32(0, true);
    const mouse = this.termGet('MOUSE_TRACKING', 1).getUint8(0) !== 0;
    return {
      altScreen: screen === this.val('GhosttyTerminalScreen', 'ALTERNATE'),
      bracketedPaste: this.mode(2004, false),
      mouseTracking: mouse,
    };
  }

  defaultColors(): { fg: number; bg: number } {
    return { fg: this.fg, bg: this.bg };
  }

  historyLength(): number {
    return this.termGet('SCROLLBACK_ROWS', 4).getUint32(0, true);
  }

  readHistoryRow(index: number, into: ScreenCells): number {
    const ex = this.ex;
    const pt = this.scratch + 1024;
    const ref = this.scratch + 1064;
    const cell = this.scratch + 1080;
    const style = this.scratch + 1096;
    const tagOff = this.field('GhosttyPoint', 'tag').offset;
    const valOff = this.field('GhosttyPoint', 'value').offset;
    const xOff = this.field('GhosttyPointCoordinate', 'x').offset;
    const yOff = this.field('GhosttyPointCoordinate', 'y').offset;
    const fb = this.flagBits;
    let n = 0;
    for (let x = 0; x < this._cols; x++) {
      let dv = this.dv();
      dv.setInt32(pt + tagOff, this.val('GhosttyPointTag', 'HISTORY'), true);
      dv.setUint16(pt + valOff + xOff, x, true);
      dv.setUint32(pt + valOff + yOff, index, true);
      if (ex.ghostty_terminal_grid_ref(this.term, pt, ref) !== SUCCESS) break;
      if (ex.ghostty_grid_ref_cell(ref, cell) !== SUCCESS) break;
      const raw = new Uint32Array(this.mem, cell, 2);
      const lo = raw[0];
      const hi = raw[1];
      const get = (f: { lsb: number; width: number }) =>
        f.lsb >= 32 ? Math.floor(hi / 2 ** (f.lsb - 32)) % 2 ** f.width : (Math.floor(lo / 2 ** f.lsb) + hi * 2 ** (32 - f.lsb)) % 2 ** f.width;
      const tag = get(this.cTag);
      const wide = get(this.cWide);
      into.cp[x] = tag <= 1 ? get(this.cCp) : 0;
      into.width[x] = wide === this.val('GhosttyCellWide', 'WIDE') ? 2 : wide === this.val('GhosttyCellWide', 'SPACER_TAIL') ? 0 : 1;
      into.graphemeLen[x] = 0;
      let fg = this.fg;
      let bg = this.bg;
      let attrs = 0;
      if (get(this.cStyle) !== 0) {
        dv = this.dv();
        dv.setUint32(style, this.size('GhosttyStyle'), true);
        ex.ghostty_grid_ref_style(ref, style);
        dv = this.dv();
        const color = (o: number, fallback: number) => {
          const tag = dv.getUint8(style + o);
          if (tag === this.val('GhosttyStyleColorTag', 'PALETTE')) return this.palette[dv.getUint8(style + o + 1)];
          if (tag === this.val('GhosttyStyleColorTag', 'RGB')) return this.rgb(dv, style + o + 1);
          return fallback;
        };
        fg = color(this.field('GhosttyStyle', 'fg_color').offset, fg);
        bg = color(this.field('GhosttyStyle', 'bg_color').offset, bg);
        const flags = dv.getUint16(style + this.field('GhosttyStyle', 'flags').offset, true);
        const has = (k: string) => Math.floor(flags / 2 ** fb[k].lsb) % 2 ** fb[k].width !== 0;
        attrs =
          (has('bold') ? ATTR_BOLD : 0) |
          (has('italic') ? ATTR_ITALIC : 0) |
          (has('faint') ? ATTR_FAINT : 0) |
          (has('inverse') ? ATTR_INVERSE : 0) |
          (has('invisible') ? ATTR_INVISIBLE : 0) |
          (has('strikethrough') ? ATTR_STRIKE : 0) |
          (has('underline') ? ATTR_UNDERLINE : 0);
      }
      into.fg[x] = fg;
      into.bg[x] = bg;
      into.attrs[x] = attrs;
      n++;
    }
    return n;
  }

  /**
   * The screen and scrollback as libghostty's own formatter writes them
   * (`plain`, `vt` or `html`). This is the library reading itself, so it is
   * the reference the cell reads above are checked against.
   */
  format(kind: 'plain' | 'vt' | 'html' = 'plain'): string {
    const ex = this.ex;
    const fmt = this.makeHandle((o) => ex.ghostty_formatter_terminal_new(0, o, this.term), 'formatter_terminal_new');
    try {
      this.dv().setInt32(this.scratch, this.val('GhosttyFormatterFormat', kind.toUpperCase()), true);
      this.check(ex.ghostty_formatter_set(fmt, this.val('GhosttyFormatterOption', 'EMIT'), this.scratch), 'formatter_set');
      const outPtr = ex.ghostty_wasm_alloc_opaque();
      const outLen = ex.ghostty_wasm_alloc(4);
      this.check(ex.ghostty_formatter_format_alloc(fmt, 0, outPtr, outLen), 'formatter_format_alloc');
      const ptr = ex.ghostty_wasm_take_opaque(outPtr);
      const len = this.dv().getUint32(outLen, true);
      const text = new TextDecoder().decode(new Uint8Array(this.mem, ptr, len));
      ex.ghostty_wasm_free(ptr, len);
      ex.ghostty_wasm_free_opaque(outPtr);
      ex.ghostty_wasm_free(outLen, 4);
      return text;
    } finally {
      ex.ghostty_formatter_free(fmt);
    }
  }

  /** Memory the terminal's instance holds, in bytes. */
  get memoryBytes(): number {
    return this.mem.byteLength;
  }

  free(): void {
    const ex = this.ex;
    ex.ghostty_render_state_row_cells_free(this.rowCells);
    ex.ghostty_render_state_row_iterator_free(this.iter);
    ex.ghostty_render_state_free(this.rs);
    ex.ghostty_terminal_free(this.term);
  }
}
