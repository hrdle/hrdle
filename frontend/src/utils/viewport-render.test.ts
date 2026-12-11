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
