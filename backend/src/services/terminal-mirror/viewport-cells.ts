import type { PaneViewport } from '../../../../shared/types';
import { CellScreen } from './cells';
import type { VtModule, VtTerminal } from './vt';

let scratch: { term: VtTerminal; screen: CellScreen } | null = null;

/**
 * A viewport as cells: a scrolled view, or the live screen of a block with no
 * kept copy. Its rows are written into one scratch terminal shared by every
 * caller, so it is synchronous and the caller encodes it before yielding;
 * the screen's generations tell each encoder it changed.
 */
export function viewportCells(vt: VtModule, viewport: PaneViewport): CellScreen {
  if (!scratch) {
    const term = vt.create(viewport.cols, viewport.rows, 0);
    scratch = { term, screen: new CellScreen(term) };
  }
  const { term, screen } = scratch;
  if (term.cols !== viewport.cols || term.rows !== viewport.rows) term.resize(viewport.cols, viewport.rows);
  let seq = '\x1bc';
  if (viewport.modes.altScreen) seq += '\x1b[?1049h';
  if (viewport.modes.bracketedPaste) seq += '\x1b[?2004h';
  for (let i = 0; i < viewport.rows; i++) seq += `\x1b[${i + 1};1H\x1b[0m${viewport.lines[i] ?? ''}`;
  seq += `\x1b[0m\x1b[${viewport.cursor.y + 1};${viewport.cursor.x + 1}H${viewport.cursor.visible ? '\x1b[?25h' : '\x1b[?25l'}`;
  term.write(new TextEncoder().encode(seq));
  screen.sync();
  screen.history = viewport.historySize;
  return screen;
}
