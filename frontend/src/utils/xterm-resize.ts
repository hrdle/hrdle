import type { ITerminalOptions, Terminal } from "@xterm/xterm";

/**
 * Turns off xterm.js's rewrapping of long rows when the columns shrink. With
 * no scrollback the rows it adds push the screen past the end of the buffer:
 * rows are drawn one off, and a write to the missing one throws, after which
 * nothing more is written. The server sends the whole screen again anyway.
 */
export const NO_REWRAP = {
	windowsPty: { backend: "winpty", buildNumber: 1 },
} satisfies ITerminalOptions;

interface Row {
	length: number;
	resize(cols: number, fill: unknown): boolean;
}
interface Buffer {
	lines: { length: number; get(i: number): Row | undefined };
	getNullCell(): unknown;
}
interface Internals {
	_core?: { _bufferService?: { buffers?: { normal: Buffer; alt: Buffer } } };
}

/**
 * Cuts the rows at the terminal's width whenever it changes. xterm.js leaves
 * that to the rewrapping, and without it a copy of several rows takes along
 * what is left past the edge. Nothing it exports reaches those cells.
 */
export function cutRowsOnResize(term: Terminal): void {
	term.onResize(({ cols }) => {
		const buffers = (term as unknown as Internals)._core?._bufferService?.buffers;
		if (!buffers) return;
		for (const buffer of [buffers.normal, buffers.alt]) {
			for (let i = 0; i < buffer.lines.length; i++) {
				const row = buffer.lines.get(i);
				if (row && row.length > cols) row.resize(cols, buffer.getNullCell());
			}
		}
	});
}
