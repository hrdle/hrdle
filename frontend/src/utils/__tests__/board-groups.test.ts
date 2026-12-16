import { describe, expect, test } from "bun:test";
import type {
	ExtendedSessionResponse,
	IndicatorState,
	BlockInfo,
} from "../../../../shared/types";
import {
	boardGroupOf,
	boardPaneOf,
	groupSessionsForBoard,
} from "../../../../shared/board-groups";

function pane(
	blockId: string,
	indicatorState: IndicatorState | undefined,
	extra: Partial<BlockInfo> = {},
): BlockInfo {
	return { blockId, isActive: false, agent: "claude", indicatorState, ...extra };
}

function session(
	id: string,
	fields: Partial<ExtendedSessionResponse>,
): ExtendedSessionResponse {
	return {
		id,
		name: id,
		createdAt: "",
		lastAccessedAt: "",
		state: "idle",
		...fields,
	} as ExtendedSessionResponse;
}

describe("boardGroupOf", () => {
	test("a waiting pane puts the workspace under needs-you", () => {
		const s = session("a", { blocks: [pane("%1", "waiting_input")] });
		expect(boardGroupOf(s)).toBe("needsYou");
	});

	test("finished and not looked at is its own group, apart from idle", () => {
		const unseen = session("a", {
			blocks: [pane("%1", "completed", { unseen: true })],
		});
		const seen = session("b", { blocks: [pane("%1", "completed")] });
		expect(boardGroupOf(unseen)).toBe("unseen");
		expect(boardGroupOf(seen)).toBe("idle");
	});

	test("the pane that most needs a person decides", () => {
		const s = session("a", {
			blocks: [
				pane("%1", "completed", { unseen: true }),
				pane("%2", "processing"),
				pane("%3", "waiting_input"),
			],
		});
		expect(boardGroupOf(s)).toBe("needsYou");
	});

	test("still working outranks finished-unseen in the same workspace", () => {
		const s = session("a", {
			blocks: [pane("%1", "completed", { unseen: true }), pane("%2", "processing")],
		});
		expect(boardGroupOf(s)).toBe("working");
	});

	test("a shell pane beside an agent does not count", () => {
		const s = session("a", {
			blocks: [
				pane("%1", "completed"),
				{ blockId: "%2", isActive: true, indicatorState: "processing" },
			],
		});
		expect(boardGroupOf(s)).toBe("idle");
	});

	test("without pane detail the session's own fields are used", () => {
		expect(boardGroupOf(session("a", { indicatorState: "processing" }))).toBe(
			"working",
		);
		expect(
			boardGroupOf(session("b", { indicatorState: "completed", unseen: true })),
		).toBe("unseen");
		expect(boardGroupOf(session("c", {}))).toBe("idle");
	});
});

describe("a program that is not an agent", () => {
	const program = (indicatorState: IndicatorState, extra: Partial<BlockInfo> = {}) =>
		pane("%9", indicatorState, { agent: undefined, program: "kimi-code", ...extra });

	test("is grouped by its own state, beside an agent too", () => {
		expect(boardGroupOf(session("a", { blocks: [program("processing")] }))).toBe("working");
		expect(boardGroupOf(session("b", { blocks: [program("completed", { unseen: true })] }))).toBe("unseen");
		const mixed = session("c", { blocks: [pane("%1", "completed"), program("waiting_input")] });
		expect(boardGroupOf(mixed)).toBe("needsYou");
		expect(boardPaneOf(mixed)?.blockId).toBe("%9");
	});
});

describe("boardPaneOf", () => {
	test("is the pane that put the workspace in its group", () => {
		const s = session("a", {
			blocks: [pane("%1", "completed"), pane("%2", "completed", { unseen: true })],
		});
		expect(boardPaneOf(s)?.blockId).toBe("%2");
	});

	test("falls back to the first pane when there is no agent", () => {
		const s = session("a", { blocks: [{ blockId: "%7", isActive: true }] });
		expect(boardPaneOf(s)?.blockId).toBe("%7");
		expect(boardPaneOf(session("b", {}))).toBeUndefined();
	});
});

describe("groupSessionsForBoard", () => {
	test("every session lands in exactly one group, in arrival order", () => {
		const sessions = [
			session("idle1", { blocks: [pane("%1", "completed")] }),
			session("work1", { blocks: [pane("%1", "processing")] }),
			session("wait1", { blocks: [pane("%1", "waiting_input")] }),
			session("done1", { blocks: [pane("%1", "completed", { unseen: true })] }),
			session("work2", { blocks: [pane("%1", "processing")] }),
		];
		const g = groupSessionsForBoard(sessions);
		expect(g.needsYou.map((s) => s.id)).toEqual(["wait1"]);
		expect(g.unseen.map((s) => s.id)).toEqual(["done1"]);
		expect(g.working.map((s) => s.id)).toEqual(["work1", "work2"]);
		expect(g.idle.map((s) => s.id)).toEqual(["idle1"]);
	});
});
