/**
 * Translate a PaneViewport into VT bytes for xterm.js.
 *
 * The server-side scrollback model treats herdr (`pane.read`) as the
 * canonical source for both visible region and history. xterm.js is configured
 * with `scrollback: 0`
 * and is used purely as an ANSI rendering surface — we clear + write the
 * `rows`×`cols` window from the viewport on each apply.
 */

import type { PaneViewport } from "../../../shared/types";
import { adaptLineForLight } from "./light-truecolor";
import { type TerminalTone, toneLine } from "./terminal-tone";

export function viewportToVTSequence(
	viewport: PaneViewport,
	options: { light?: boolean; tone?: TerminalTone | null } = {},
): string {
	const adapt = options.tone
		? (line: string) => toneLine(line, options.tone as TerminalTone)
		: options.light
			? adaptLineForLight
			: null;
	let s = "";
	// Hide cursor while we paint to avoid a flicker train.
	s += "\x1b[?25l";
	// Synchronize altScreen mode. The server's pane read returns the visible
	// surface of whichever buffer is active, so the client just needs to be
	// on the matching buffer before the line writes land.
	s += viewport.modes.altScreen ? "\x1b[?1049h" : "\x1b[?1049l";
	s += viewport.modes.bracketedPaste ? "\x1b[?2004h" : "\x1b[?2004l";

	for (let i = 0; i < viewport.rows; i++) {
		// Position at column 1 of row (i+1), then erase the row before writing
		// so leftover content from the previous viewport can't show through.
		const line = viewport.lines[i] ?? "";
		s += `\x1b[${i + 1};1H\x1b[2K${adapt ? adapt(line) : line}`;
	}

	// Cursor: only painted when the client is viewing the live edge. In
	// scrolled mode the server reports visible=false so we hide it here.
	s += `\x1b[${viewport.cursor.y + 1};${viewport.cursor.x + 1}H`;
	s += viewport.cursor.visible ? "\x1b[?25h" : "\x1b[?25l";
	return s;
}
