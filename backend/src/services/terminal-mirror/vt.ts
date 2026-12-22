import wasmPath from './ghostty-vt.wasm' with { type: 'file' };

/**
 * Ghostty's libghostty-vt (`ghostty-vt.wasm`, see NOTICE.md and
 * scripts/build-ghostty-vt.sh) driven through its public C API. Rex keeps each
 * block's screen with the same library, so a terminal restored from the
 * snapshot Rex sends and fed the same output ends up as Rex's screen.
 *
 * Struct layouts and enum values come from the module's own manifest
 * (`ghostty_type_json`), as the library asks of WebAssembly callers.
 */

// biome-ignore lint/suspicious/noExplicitAny: wasm exports are untyped
type Exports = any;

interface Field {
  offset: number;
  size: number;
}

interface Manifest {
  library_version: string;
  types: Record<string, { size?: number; fields?: Record<string, Field>; values?: Record<string, number> }>;
}

interface BitField {
  lsb: number;
  width: number;
}

/** A field of a packed struct, by its path through nested packed structs and union arms. */
function bitField(m: Manifest, type: string, path: string[]): BitField {
  // biome-ignore lint/suspicious/noExplicitAny: walking the manifest
  let node: any = m.types[type];
  let lsb = 0;
  for (const name of path) {
    const f = node?.bits?.[name] ?? node?.arms?.[name];
    if (!f) throw new Error(`libghostty manifest: ${type}.${path.join('.')} not found`);
    lsb += f.lsb ?? 0;
    node = f;
  }
  return { lsb, width: node.width };
}

/** Where `readCells` puts a screen's cells. Colors are cellwire color codes. */
export interface CellTarget {
  cols: number;
  rows: number;
  cp: Uint32Array;
  fg: Uint32Array;
  bg: Uint32Array;
  attrs: Uint8Array;
  /** WIDTH_* of shared/cellwire. */
  wd: Uint8Array;
  /** Grapheme clusters by cell index, for cells of more than one codepoint. */
  clusters: Map<number, string>;
  resize(cols: number, rows: number): void;
  /** Row y was read again. */
  touched(y: number): void;
}

const SUCCESS = 0;
const NO_VALUE = -4;

const ATTR_BOLD = 1;
const ATTR_ITALIC = 2;
const ATTR_UNDERLINE = 4;
const ATTR_STRIKE = 8;
const ATTR_INVERSE = 16;
const ATTR_INVISIBLE = 32;
const ATTR_BLINK = 64;
const ATTR_FAINT = 128;
const COLOR_RGB = 0x1000000;

/** A compiled libghostty-vt; every terminal gets an instance of its own, freed whole by dropping it. */
export class VtModule {
  private constructor(
    private readonly module: WebAssembly.Module,
    readonly manifest: Manifest,
  ) {}

  static async compile(wasm: BufferSource): Promise<VtModule> {
    const module = await WebAssembly.compile(wasm);
    const ex = new WebAssembly.Instance(module, { env: { log: () => {} } }).exports as Exports;
    const ptr = ex.ghostty_type_json();
    const bytes = new Uint8Array((ex.memory as WebAssembly.Memory).buffer, ptr);
    const manifest = JSON.parse(new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)))) as Manifest;
    return new VtModule(module, manifest);
  }

  get version(): string {
    return this.manifest.library_version;
  }

  private terminal(): VtTerminal {
    const ex = new WebAssembly.Instance(this.module, { env: { log: () => {} } }).exports;
    return new VtTerminal(ex, this.manifest);
  }

  create(cols: number, rows: number, scrollbackBytes: number): VtTerminal {
    const t = this.terminal();
    t.init(cols, rows, scrollbackBytes);
    return t;
  }

  /**
   * A terminal restored from a libghostty snapshot (the `GHOSTSNP` a Rex data
   * connection opens with), keeping at most about `historyRows` of its
   * scrollback, the newest: a long one restored whole takes tens of megabytes.
   */
  restore(snapshot: Uint8Array, historyRows: number, scrollbackBytes: number): VtTerminal {
    const t = this.terminal();
    t.initFromSnapshot(snapshot, historyRows, scrollbackBytes);
    return t;
  }
}

let loading: Promise<VtModule> | null = null;
let failed = false;

/** The module embedded in this build, compiled once. */
export function loadVt(): Promise<VtModule> {
  loading ??= Bun.file(wasmPath)
    .arrayBuffer()
    .then((b) => VtModule.compile(b))
    .catch((err) => {
      failed = true;
      throw err;
    });
  return loading;
}

/** Whether loading it has failed, which it will again: known once something has asked. */
export function vtFailed(): boolean {
  return failed;
}

export interface VtScreen {
  /** The visible rows, top first, as VT. */
  text: string;
  cursor: { x: number; y: number; visible: boolean };
  altScreen: boolean;
  bracketedPaste: boolean;
  cols: number;
  rows: number;
  historyRows: number;
}

// Offsets into the scratch block.
const PT = 1024;
const START = 1064;
const END = 1072;
const SEL = 1088;
const OUT_LEN = 1120;

export class VtTerminal {
  private term = 0;
  private fmt = 0;
  private scratch = 0;
  private inPtr = 0;
  private inCap = 0;
  private rs = 0;
  private iter = 0;
  private rowCells = 0;
  private cellLayout: CellLayout | null = null;
  private rowStyles = new Map<number, { fg: number; bg: number; attrs: number }>();

  constructor(
    private readonly ex: Exports,
    private readonly m: Manifest,
  ) {}

  private get mem(): ArrayBuffer {
    return (this.ex.memory as WebAssembly.Memory).buffer as ArrayBuffer;
  }

  private dvCache: DataView | null = null;

  /** A view of the module's memory, made again only when the memory has grown (which detaches the old one). */
  private dv(): DataView {
    const mem = this.mem;
    if (this.dvCache?.buffer !== mem) this.dvCache = new DataView(mem);
    return this.dvCache;
  }

  private val(type: string, name: string): number {
    const v = this.m.types[type]?.values?.[name];
    if (v === undefined) throw new Error(`libghostty manifest: ${type}.${name} not found`);
    return v;
  }

  private field(type: string, name: string): Field {
    const f = this.m.types[type]?.fields?.[name];
    if (!f) throw new Error(`libghostty manifest: ${type}.${name} not found`);
    return f;
  }

  private check(r: number, what: string): void {
    if (r !== SUCCESS) throw new Error(`libghostty: ${what} failed (${r})`);
  }

  /** Calls a constructor that writes an opaque handle through an out pointer. */
  private handle(fn: (out: number) => number, what: string): number {
    const out = this.ex.ghostty_wasm_alloc_opaque();
    const r = fn(out);
    const h = this.ex.ghostty_wasm_take_opaque(out);
    this.ex.ghostty_wasm_free_opaque(out);
    this.check(r, what);
    return h;
  }

  /**
   * History is dropped a whole page at a time, oldest first, once it passes
   * the limit, so what is kept runs between the limit less a page and the
   * limit. The limit is in bytes because a row's size goes with its width.
   */
  private setup(scrollbackBytes: number): void {
    const ex = this.ex;
    this.scratch = ex.ghostty_wasm_alloc(4096);
    this.dv().setUint32(this.scratch, scrollbackBytes, true);
    this.check(ex.ghostty_terminal_set(this.term, this.val('GhosttyTerminalOption', 'SCROLLBACK_MAX_BYTES'), this.scratch), 'terminal_set SCROLLBACK_MAX_BYTES');
    this.fmt = this.handle((o) => ex.ghostty_formatter_terminal_new(0, o, this.term), 'formatter_terminal_new');
    const set = (opt: string, write: (dv: DataView) => void) => {
      write(this.dv());
      this.check(ex.ghostty_formatter_set(this.fmt, this.val('GhosttyFormatterOption', opt), this.scratch), `formatter_set ${opt}`);
    };
    set('EMIT', (dv) => dv.setInt32(this.scratch, this.val('GhosttyFormatterFormat', 'VT'), true));
    // Rex's `format` adds none of these unless asked, and a palette written
    // into the first row would recolour the page's terminal.
    set('EXTRAS', (dv) => dv.setUint32(this.scratch, 0, true));
  }

  /** @internal */
  init(cols: number, rows: number, scrollbackBytes: number): void {
    this.term = this.handle((o) => this.ex.ghostty_terminal_new(0, o, cols, rows), 'terminal_new');
    this.setup(scrollbackBytes);
  }

  /** @internal */
  initFromSnapshot(snapshot: Uint8Array, historyRows: number, scrollbackBytes: number): void {
    const ex = this.ex;
    const buf = ex.ghostty_wasm_alloc(snapshot.length);
    new Uint8Array(this.mem).set(snapshot, buf);
    const dec = this.handle((o) => ex.ghostty_snapshot_decoder_new_buf(0, o, buf, snapshot.length), 'snapshot_decoder_new_buf');
    try {
      // The screen comes first, then the history newest page first, so
      // stopping early keeps the rows nearest the screen.
      this.term = this.handle((o) => ex.ghostty_snapshot_decoder_ready(dec, o), 'snapshot_decoder_ready');
      const out = ex.ghostty_wasm_alloc(8);
      const rowsKey = this.val('GhosttyTerminalData', 'SCROLLBACK_ROWS');
      for (;;) {
        ex.ghostty_terminal_get(this.term, rowsKey, out);
        if (this.dv().getUint32(out, true) >= historyRows) break;
        if (ex.ghostty_snapshot_decoder_next(dec) !== SUCCESS) break;
      }
      ex.ghostty_wasm_free(out, 8);
    } finally {
      ex.ghostty_snapshot_decoder_free(dec);
      ex.ghostty_wasm_free(buf, snapshot.length);
    }
    this.setup(scrollbackBytes);
  }

  write(data: Uint8Array): void {
    if (data.length === 0) return;
    if (this.inCap < data.length) {
      if (this.inPtr) this.ex.ghostty_wasm_free(this.inPtr, this.inCap);
      this.inCap = Math.max(data.length, 65536);
      this.inPtr = this.ex.ghostty_wasm_alloc(this.inCap);
    }
    new Uint8Array(this.mem).set(data, this.inPtr);
    this.ex.ghostty_terminal_vt_write(this.term, this.inPtr, data.length);
  }

  resize(cols: number, rows: number): void {
    this.check(this.ex.ghostty_terminal_resize(this.term, cols, rows, 8, 16), 'terminal_resize');
  }

  private get(name: string): DataView {
    this.check(this.ex.ghostty_terminal_get(this.term, this.val('GhosttyTerminalData', name), this.scratch), `terminal_get ${name}`);
    return new DataView(this.mem, this.scratch, 8);
  }

  get cols(): number {
    return this.get('COLS').getUint16(0, true);
  }

  get rows(): number {
    return this.get('ROWS').getUint16(0, true);
  }

  get historyRows(): number {
    return this.get('SCROLLBACK_ROWS').getUint32(0, true);
  }

  private mode(value: number): boolean {
    const dv = this.dv();
    dv.setUint16(this.scratch, value & 0x7fff, true);
    dv.setUint8(this.scratch + 2, 0);
    if (this.ex.ghostty_terminal_get(this.term, this.val('GhosttyTerminalData', 'MODE'), this.scratch) !== SUCCESS) return false;
    return this.dv().getUint8(this.scratch + this.field('GhosttyTerminalModeConfig', 'value').offset) !== 0;
  }

  screen(): VtScreen {
    return {
      text: this.format('ACTIVE', 0, false),
      cursor: this.cursor(),
      altScreen: this.altScreen,
      bracketedPaste: this.bracketedPaste,
      cols: this.cols,
      rows: this.rows,
      historyRows: this.historyRows,
    };
  }

  /** The history it holds and then the screen, as VT, one row a line. */
  recent(): string {
    return this.historyRows > 0 ? this.format('HISTORY', 0, false) : this.format('ACTIVE', 0, false);
  }

  /** Every row from (0, y) in the given coordinate space to the bottom right of the screen. */
  private format(tag: 'ACTIVE' | 'HISTORY', y: number, trim: boolean): string {
    const ex = this.ex;
    const s = this.scratch;
    const ref = (at: number, t: string, px: number, py: number) => {
      const dv = this.dv();
      for (let i = 0; i < 24; i++) dv.setUint8(s + PT + i, 0);
      const value = this.field('GhosttyPoint', 'value').offset;
      dv.setInt32(s + PT + this.field('GhosttyPoint', 'tag').offset, this.val('GhosttyPointTag', t), true);
      dv.setUint16(s + PT + value + this.field('GhosttyPointCoordinate', 'x').offset, px, true);
      dv.setUint32(s + PT + value + this.field('GhosttyPointCoordinate', 'y').offset, py, true);
      this.check(ex.ghostty_terminal_grid_ref(this.term, s + PT, s + at), 'terminal_grid_ref');
    };
    ref(START, tag, 0, y);
    ref(END, 'ACTIVE', this.cols - 1, this.rows - 1);
    const mem = new Uint8Array(this.mem);
    const ref8 = this.field('GhosttySelection', 'start').size;
    mem.copyWithin(s + SEL + this.field('GhosttySelection', 'start').offset, s + START, s + START + ref8);
    mem.copyWithin(s + SEL + this.field('GhosttySelection', 'end').offset, s + END, s + END + ref8);
    mem[s + SEL + this.field('GhosttySelection', 'rectangle').offset] = 0;
    this.check(ex.ghostty_formatter_set(this.fmt, this.val('GhosttyFormatterOption', 'SELECTION'), s + SEL), 'formatter_set SELECTION');
    mem[s + PT] = trim ? 1 : 0;
    this.check(ex.ghostty_formatter_set(this.fmt, this.val('GhosttyFormatterOption', 'TRIM'), s + PT), 'formatter_set TRIM');
    const outPtr = ex.ghostty_wasm_alloc_opaque();
    try {
      this.check(ex.ghostty_formatter_format_alloc(this.fmt, 0, outPtr, s + OUT_LEN), 'formatter_format_alloc');
      const ptr = ex.ghostty_wasm_take_opaque(outPtr);
      const len = this.dv().getUint32(s + OUT_LEN, true);
      const text = new TextDecoder().decode(new Uint8Array(this.mem, ptr, len));
      ex.ghostty_free(0, ptr, len);
      return text.replace(/\r\n/g, '\n');
    } finally {
      ex.ghostty_wasm_free_opaque(outPtr);
    }
  }

  get altScreen(): boolean {
    return this.get('ACTIVE_SCREEN').getInt32(0, true) === this.val('GhosttyTerminalScreen', 'ALTERNATE');
  }

  get bracketedPaste(): boolean {
    return this.mode(2004);
  }

  cursor(): { x: number; y: number; visible: boolean } {
    return {
      x: this.get('CURSOR_X').getUint16(0, true),
      y: this.get('CURSOR_Y').getUint16(0, true),
      visible: this.get('CURSOR_VISIBLE').getUint8(0) !== 0,
    };
  }

  private layout(): CellLayout {
    if (this.cellLayout) return this.cellLayout;
    const m = this.m;
    const flags: Record<string, BitField> = {};
    for (const f of ['bold', 'italic', 'faint', 'blink', 'inverse', 'invisible', 'strikethrough', 'underline']) {
      flags[f] = bitField(m, 'GhosttyStyleFlags', [f]);
    }
    this.cellLayout = {
      tag: bitField(m, 'GhosttyCell', ['content_tag']),
      cp: bitField(m, 'GhosttyCell', ['content', 'CODEPOINT', 'codepoint']),
      style: bitField(m, 'GhosttyCell', ['style_id']),
      wide: bitField(m, 'GhosttyCell', ['wide']),
      bgIndex: bitField(m, 'GhosttyCell', ['content', 'BG_COLOR_PALETTE', 'index']),
      bgR: bitField(m, 'GhosttyCell', ['content', 'BG_COLOR_RGB', 'r']),
      flags,
      attrBits: (
        [
          ['bold', ATTR_BOLD],
          ['italic', ATTR_ITALIC],
          ['faint', ATTR_FAINT],
          ['blink', ATTR_BLINK],
          ['inverse', ATTR_INVERSE],
          ['invisible', ATTR_INVISIBLE],
          ['strikethrough', ATTR_STRIKE],
          ['underline', ATTR_UNDERLINE],
        ] as const
      ).map(([name, attr]) => [flags[name].lsb, 2 ** flags[name].width - 1, attr]),
      rowCellsRaw: this.val('GhosttyRenderStateRowData', 'CELLS_RAW'),
      rowCellsData: this.val('GhosttyRenderStateRowData', 'CELLS'),
      cellStyleData: this.val('GhosttyRenderStateRowCellsData', 'STYLE'),
      cellGraphemesData: this.val('GhosttyRenderStateRowCellsData', 'GRAPHEMES_BUF'),
      cpBufPtr: this.field('GhosttyCodepointBuffer', 'ptr').offset,
      cpBufCap: this.field('GhosttyCodepointBuffer', 'cap').offset,
      cpBufLen: this.field('GhosttyCodepointBuffer', 'len').offset,
      tagGrapheme: this.val('GhosttyCellContentTag', 'CODEPOINT_GRAPHEME'),
      tagBgPalette: this.val('GhosttyCellContentTag', 'BG_COLOR_PALETTE'),
      tagBgRgb: this.val('GhosttyCellContentTag', 'BG_COLOR_RGB'),
      wideWide: this.val('GhosttyCellWide', 'WIDE'),
      wideTail: this.val('GhosttyCellWide', 'SPACER_TAIL'),
      wideHead: this.val('GhosttyCellWide', 'SPACER_HEAD'),
      colorPalette: this.val('GhosttyStyleColorTag', 'PALETTE'),
      colorRgb: this.val('GhosttyStyleColorTag', 'RGB'),
      styleFg: this.field('GhosttyStyle', 'fg_color').offset,
      styleBg: this.field('GhosttyStyle', 'bg_color').offset,
      styleFlags: this.field('GhosttyStyle', 'flags').offset,
    };
    this.rs = this.handle((o) => this.ex.ghostty_render_state_new(0, o), 'render_state_new');
    this.iter = this.handle((o) => this.ex.ghostty_render_state_row_iterator_new(0, o), 'row_iterator_new');
    this.rowCells = this.handle((o) => this.ex.ghostty_render_state_row_cells_new(0, o), 'row_cells_new');
    return this.cellLayout;
  }

  /**
   * Reads the screen's cells into `into`: the rows that changed since the last
   * call, or every row the first time, after a resize and when libghostty
   * says the whole screen is to be redrawn. Colors stay unresolved (default,
   * palette index or RGB), so the page can resolve them with its own theme.
   */
  readCells(into: CellTarget): void {
    const ex = this.ex;
    const L = this.layout();
    this.check(ex.ghostty_render_state_update(this.rs, this.term), 'render_state_update');
    const cols = this.cols;
    const rows = this.rows;
    let full = false;
    if (cols !== into.cols || rows !== into.rows) {
      into.resize(cols, rows);
      full = true;
    }
    const s = this.scratch;
    this.check(ex.ghostty_render_state_get(this.rs, this.val('GhosttyRenderStateData', 'DIRTY'), s), 'render_state_get DIRTY');
    const dirty = this.dv().getInt32(s, true);
    if (dirty === this.val('GhosttyRenderStateDirty', 'FALSE') && !full) return;
    if (dirty === this.val('GhosttyRenderStateDirty', 'FULL')) full = true;

    // The iterator handle is filled in place by the get.
    const it = s + 64;
    this.dv().setUint32(it, this.iter, true);
    this.check(ex.ghostty_render_state_get(this.rs, this.val('GhosttyRenderStateData', 'ROW_ITERATOR'), it), 'render_state_get ROW_ITERATOR');
    const yOut = s + 72;
    if (full) {
      let y = 0;
      while (y < rows && ex.ghostty_render_state_row_iterator_next(this.iter)) this.readRow(into, y++, L);
    } else {
      while (ex.ghostty_render_state_row_iterator_next_dirty(this.iter, yOut)) {
        const y = this.dv().getUint16(yOut, true);
        if (y < rows) this.readRow(into, y, L);
      }
    }
    ex.ghostty_render_state_clean(this.rs);
  }

  private readRow(into: CellTarget, y: number, L: CellLayout): void {
    const ex = this.ex;
    const s = this.scratch;
    const view = s + 80;
    this.check(ex.ghostty_render_state_row_get(this.iter, L.rowCellsRaw, view), 'row CELLS_RAW');
    const dv = this.dv();
    const ptr = dv.getUint32(view, true);
    const cols = into.cols;
    const len = Math.min(dv.getUint32(view + 4, true), cols);
    const base = y * cols;
    // Style ids belong to the page a row is on, so they are cached per row only.
    const styles = this.rowStyles;
    styles.clear();
    let cellsReady = false;
    const selectCell = (x: number) => {
      if (!cellsReady) {
        const p = s + 96;
        this.dv().setUint32(p, this.rowCells, true);
        this.check(ex.ghostty_render_state_row_get(this.iter, L.rowCellsData, p), 'row CELLS');
        cellsReady = true;
      }
      this.check(ex.ghostty_render_state_row_cells_select(this.rowCells, x), 'row_cells_select');
    };
    let raw = new Uint32Array(this.mem, ptr, len * 2);
    // Fields that straddle the two halves are joined with arithmetic, since
    // JS bit operators stop at 32 bits.
    const bits = (x: number, f: BitField) => {
      const lo = raw[x * 2];
      const hi = raw[x * 2 + 1];
      if (f.lsb >= 32) return (hi >>> (f.lsb - 32)) & (2 ** f.width - 1);
      if (f.lsb + f.width <= 32) return f.width === 32 ? lo >>> f.lsb : (lo >>> f.lsb) & (2 ** f.width - 1);
      return (Math.floor(lo / 2 ** f.lsb) + hi * 2 ** (32 - f.lsb)) % 2 ** f.width;
    };
    for (let x = 0; x < len; x++) {
      const i = base + x;
      // A call into the module that grew its memory detaches the view.
      if (raw.length === 0 && len > 0) raw = new Uint32Array(this.mem, ptr, len * 2);
      const tag = bits(x, L.tag);
      const styleId = bits(x, L.style);
      const wide = bits(x, L.wide);
      let cp = 0;
      let fg = 0;
      let bg = 0;
      let attrs = 0;
      if (tag === L.tagBgPalette) bg = bits(x, L.bgIndex) + 1;
      else if (tag === L.tagBgRgb) {
        const r = bits(x, L.bgR);
        const g = bits(x, { lsb: L.bgR.lsb + 8, width: 8 });
        const b = bits(x, { lsb: L.bgR.lsb + 16, width: 8 });
        bg = COLOR_RGB + ((r << 16) | (g << 8) | b);
      } else cp = bits(x, L.cp);
      if (styleId !== 0) {
        let st = styles.get(styleId);
        if (!st) {
          selectCell(x);
          st = this.cellStyle(L);
          styles.set(styleId, st);
        }
        fg = st.fg;
        if (tag !== L.tagBgPalette && tag !== L.tagBgRgb) bg = st.bg;
        attrs = st.attrs;
      }
      into.cp[i] = cp;
      into.fg[i] = fg;
      into.bg[i] = bg;
      into.attrs[i] = attrs;
      into.wd[i] = wide === L.wideWide ? 2 : wide === L.wideTail ? 0 : 1;
      if (wide === L.wideHead) into.cp[i] = 0;
      if (tag === L.tagGrapheme) {
        selectCell(x);
        const cps = this.cellGraphemes(L);
        if (cps.length > 1) into.clusters.set(i, String.fromCodePoint(...cps));
        else into.clusters.delete(i);
      } else into.clusters.delete(i);
    }
    for (let x = len; x < cols; x++) {
      const i = base + x;
      into.cp[i] = 0;
      into.fg[i] = 0;
      into.bg[i] = 0;
      into.attrs[i] = 0;
      into.wd[i] = 1;
      into.clusters.delete(i);
    }
    into.touched(y);
  }

  private cellStyle(L: CellLayout): { fg: number; bg: number; attrs: number } {
    const out = this.scratch + 128;
    this.check(this.ex.ghostty_render_state_row_cells_get(this.rowCells, L.cellStyleData, out), 'cell STYLE');
    const dv = this.dv();
    const color = (at: number) => {
      const tag = dv.getUint8(out + at);
      if (tag === L.colorPalette) return dv.getUint8(out + at + 1) + 1;
      if (tag === L.colorRgb) return COLOR_RGB + ((dv.getUint8(out + at + 1) << 16) | (dv.getUint8(out + at + 2) << 8) | dv.getUint8(out + at + 3));
      return 0;
    };
    const flags = dv.getUint16(out + L.styleFlags, true);
    let attrs = 0;
    for (const [lsb, mask, attr] of L.attrBits) if ((flags >>> lsb) & mask) attrs |= attr;
    return { fg: color(L.styleFg), bg: color(L.styleBg), attrs };
  }

  private cellGraphemes(L: CellLayout): number[] {
    const buf = this.scratch + 256;
    const cps = this.scratch + 512;
    const dv = this.dv();
    dv.setUint32(buf + L.cpBufPtr, cps, true);
    dv.setUint32(buf + L.cpBufCap, 32, true);
    const r = this.ex.ghostty_render_state_row_cells_get(this.rowCells, L.cellGraphemesData, buf);
    if (r === NO_VALUE) return [];
    this.check(r, 'cell GRAPHEMES_BUF');
    const len = Math.min(32, this.dv().getUint32(buf + L.cpBufLen, true));
    return Array.from(new Uint32Array(this.mem, cps, len));
  }

  /** The terminal as a libghostty snapshot, the shape a Rex data connection opens with. */
  snapshot(): Uint8Array {
    const ex = this.ex;
    const outPtr = ex.ghostty_wasm_alloc_opaque();
    try {
      this.check(ex.ghostty_snapshot_encode_alloc(this.term, 0, outPtr, this.scratch + OUT_LEN), 'snapshot_encode_alloc');
      const ptr = ex.ghostty_wasm_take_opaque(outPtr);
      const len = this.dv().getUint32(this.scratch + OUT_LEN, true);
      const bytes = new Uint8Array(this.mem, ptr, len).slice();
      ex.ghostty_free(0, ptr, len);
      return bytes;
    } finally {
      ex.ghostty_wasm_free_opaque(outPtr);
    }
  }

  /** Memory its instance holds, in bytes. */
  get memoryBytes(): number {
    return this.mem.byteLength;
  }

  free(): void {
    if (this.rowCells) this.ex.ghostty_render_state_row_cells_free(this.rowCells);
    if (this.iter) this.ex.ghostty_render_state_row_iterator_free(this.iter);
    if (this.rs) this.ex.ghostty_render_state_free(this.rs);
    this.rowCells = 0;
    this.iter = 0;
    this.rs = 0;
    if (this.fmt) this.ex.ghostty_formatter_free(this.fmt);
    if (this.term) this.ex.ghostty_terminal_free(this.term);
    this.fmt = 0;
    this.term = 0;
  }
}

interface CellLayout {
  tag: BitField;
  cp: BitField;
  style: BitField;
  wide: BitField;
  bgIndex: BitField;
  bgR: BitField;
  flags: Record<string, BitField>;
  /** [lsb, mask, ATTR_*] for each style flag that maps to an attribute. */
  attrBits: Array<[number, number, number]>;
  rowCellsRaw: number;
  rowCellsData: number;
  cellStyleData: number;
  cellGraphemesData: number;
  cpBufPtr: number;
  cpBufCap: number;
  cpBufLen: number;
  tagGrapheme: number;
  tagBgPalette: number;
  tagBgRgb: number;
  wideWide: number;
  wideTail: number;
  wideHead: number;
  colorPalette: number;
  colorRgb: number;
  styleFg: number;
  styleBg: number;
  styleFlags: number;
}
