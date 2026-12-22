import { describe, expect, test } from "bun:test";
import { Terminal } from "@xterm/xterm";
import { cutRowsOnResize, NO_REWRAP } from "./xterm-resize";

/** A terminal with rows as wide as it is, and the cursor at the top, as a viewport leaves it. */
async function drawn(term: Terminal, alt = false) {
	const rows = Array.from({ length: term.rows }, (_, r) => `row ${r} at ${term.cols} `.repeat(term.cols).slice(0, term.cols));
	const body = rows.map((row, r) => `\x1b[${r + 1};1H\x1b[2K${row}`).join("");
	await new Promise<void>((done) => term.write(`\x1b[?1049${alt ? "h" : "l"}${body}\x1b[1;1H`, done));
	return rows;
}

const shown = (term: Terminal) =>
	Array.from({ length: term.rows }, (_, r) => term.buffer.active.getLine(term.buffer.active.viewportY + r)?.translateToString());

describe("a terminal without scrollback that changes size", () => {
	for (const alt of [false, true]) {
		test(`holds exactly the rows it was sent, ${alt ? "alternate" : "normal"} screen`, async () => {
			const term = new Terminal({ cols: 60, rows: 20, scrollback: 0, allowProposedApi: true, ...NO_REWRAP });
			cutRowsOnResize(term);
			await drawn(term, alt);
			for (const [cols, rows] of [[50, 17], [40, 12], [58, 19], [30, 19], [30, 8], [60, 20], [47, 15]]) {
				term.resize(cols, rows);
				expect(term.buffer.active.baseY).toBe(0);
				expect(term.buffer.active.length).toBe(rows);
				const rowsSent = await drawn(term, alt);
				expect(shown(term)).toEqual(rowsSent);
			}
		});
	}
});
