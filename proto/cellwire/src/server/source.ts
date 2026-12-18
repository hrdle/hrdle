/**
 * What the encoder needs from a terminal emulator. `GhosttySource` is the one
 * implementation here; anything that holds a screen as cells can be another
 * (a Rex method that hands out cells, a native libghostty binding).
 */
export interface ScreenCells {
  /** Codepoint of each cell (0 = empty). */
  cp: Uint32Array;
  /** 0xRRGGBB, already resolved from the palette. */
  fg: Uint32Array;
  bg: Uint32Array;
  /** ATTR_* bits. */
  attrs: Uint8Array;
  /** 0 = right half of a wide character, 1 narrow, 2 wide. */
  width: Uint8Array;
  /** Extra codepoints in the cell's grapheme cluster (0 for most cells). */
  graphemeLen: Uint8Array;
}

export interface ScreenSource {
  readonly cols: number;
  readonly rows: number;
  /** Brings the readable state up to date; true when every row must be treated as changed. */
  sync(): { full: boolean };
  isRowDirty(y: number): boolean;
  markClean(): void;
  readCells(into: ScreenCells): void;
  /** The whole cluster of a cell whose graphemeLen > 0, first codepoint included. */
  cluster(row: number, col: number): number[];
  cursor(): { x: number; y: number; visible: boolean };
  modes(): { altScreen: boolean; bracketedPaste: boolean; mouseTracking: boolean };
  defaultColors(): { fg: number; bg: number };
  historyLength(): number;
  /** One scrollback row, index 0 the oldest. Returns the number of cells read. */
  readHistoryRow(index: number, into: ScreenCells): number;
}

export function allocCells(n: number): ScreenCells {
  return {
    cp: new Uint32Array(n),
    fg: new Uint32Array(n),
    bg: new Uint32Array(n),
    attrs: new Uint8Array(n),
    width: new Uint8Array(n),
    graphemeLen: new Uint8Array(n),
  };
}
