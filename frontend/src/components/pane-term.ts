import type { Terminal } from "@xterm/xterm";
import type { CellTerm } from "../cellwire/cell-term";

/**
 * What draws a pane: xterm.js, or the page's own cell renderer. A union, so
 * that a call only one of them answers does not compile until it is narrowed
 * with `instanceof CellTerm`.
 */
export type PaneTerm = Terminal | CellTerm;
