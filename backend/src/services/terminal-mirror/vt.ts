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

const SUCCESS = 0;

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

/** The module embedded in this build, compiled once. */
export function loadVt(): Promise<VtModule> {
  loading ??= Bun.file(wasmPath)
    .arrayBuffer()
    .then((b) => VtModule.compile(b));
  return loading;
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

  constructor(
    private readonly ex: Exports,
    private readonly m: Manifest,
  ) {}

  private get mem(): ArrayBuffer {
    return (this.ex.memory as WebAssembly.Memory).buffer as ArrayBuffer;
  }

  private dv(): DataView {
    return new DataView(this.mem);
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
    const rows = this.rows;
    return {
      text: this.format('ACTIVE', 0, false),
      cursor: {
        x: this.get('CURSOR_X').getUint16(0, true),
        y: this.get('CURSOR_Y').getUint16(0, true),
        visible: this.get('CURSOR_VISIBLE').getUint8(0) !== 0,
      },
      altScreen: this.get('ACTIVE_SCREEN').getInt32(0, true) === this.val('GhosttyTerminalScreen', 'ALTERNATE'),
      bracketedPaste: this.mode(2004),
      cols: this.cols,
      rows,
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
    if (this.fmt) this.ex.ghostty_formatter_free(this.fmt);
    if (this.term) this.ex.ghostty_terminal_free(this.term);
    this.fmt = 0;
    this.term = 0;
  }
}
