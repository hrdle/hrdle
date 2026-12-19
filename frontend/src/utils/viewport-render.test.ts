import { describe, expect, test } from "bun:test";
import type { PaneViewport } from "../../../shared/types";
import { viewportToVTSequence } from "./viewport-render";

function viewport(bracketedPaste?: boolean): PaneViewport {
	return {
		blockId: "b",
		cols: 10,
		rows: 1,
		lines: ["$ "],
		cursor: { x: 2, y: 0, visible: true },
		modes: { altScreen: false, bracketedPaste },
		historySize: 0,
		offset: 0,
		atTail: true,
	};
}

describe("viewportToVTSequence", () => {
	test("turns bracketed paste on when the app asked for it", () => {
		expect(viewportToVTSequence(viewport(true))).toContain("\x1b[?2004h");
	});

	test("turns it off otherwise, so a paste is not wrapped for an app that cannot read it", () => {
		expect(viewportToVTSequence(viewport(false))).toContain("\x1b[?2004l");
		expect(viewportToVTSequence(viewport())).toContain("\x1b[?2004l");
	});
});

describe("viewportToVTSequence with a tone", () => {
	test("a tone wins over the light rewrite and greys fixed colours", () => {
		const viewport = {
			cols: 10,
			rows: 1,
			lines: ["\x1b[38;2;0;200;0mok\x1b[0m"],
			cursor: { x: 0, y: 0, visible: false },
			modes: { altScreen: false, bracketedPaste: false },
			historySize: 0,
			offset: 0,
			atTail: true,
		} as unknown as Parameters<typeof viewportToVTSequence>[0];
		const out = viewportToVTSequence(viewport, { light: true, tone: "mono" });
		const m = out.match(/38;2;(\d+);(\d+);(\d+)/);
		expect(m).not.toBeNull();
		expect(m?.[1]).toBe(m?.[2]);
		expect(m?.[2]).toBe(m?.[3]);
	});
});
