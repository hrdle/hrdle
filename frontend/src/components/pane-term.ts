import type { Terminal } from "@xterm/xterm";
import { CellTerm } from "../cellwire/cell-term";

/**
 * What draws a pane: xterm.js, or the page's own cell renderer. A union, so
 * that a call only one of them answers does not compile until it is narrowed
 * with `instanceof CellTerm`.
 */
export type PaneTerm = Terminal | CellTerm;

/** What a pane shows on its cursor's row, before the cursor and from it on. */
export interface CursorText {
	before: string;
	after: string;
}

/**
 * The real cursor's, which an agent that draws one of its own still leaves at
 * its caret (checked in Claude Code and Codex). The caller answers for the pane
 * not being scrolled: xterm.js is only ever given the rows on screen.
 */
export function cursorText(term: PaneTerm): CursorText | null {
	if (term instanceof CellTerm) return term.cursorText();
	const buf = term.buffer.active;
	const row = buf.getLine(buf.baseY + buf.cursorY);
	if (!row) return null;
	return { before: row.translateToString(false, 0, buf.cursorX), after: row.translateToString(false, buf.cursorX) };
}
