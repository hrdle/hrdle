import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { BlockInfo } from "../../../shared/types";
import {
	aimOnStage,
	areasOf,
	blockNames,
	firstGoal,
	half,
	judge,
	type MoveSession,
	neighbour,
	newSessionName,
	type Rect,
	sitsAt,
	targetOf,
	windowsOf,
	windowTitle,
} from "./block-move";

const t = ((key: string, values?: Record<string, unknown>) =>
	values ? `${key} ${Object.values(values).join(",")}` : key) as unknown as TFunction;

function block(blockId: string, windowId: string, area?: [number, number, number, number], extra: Partial<BlockInfo> = {}): BlockInfo {
	return {
		blockId,
		windowId,
		isActive: false,
		agent: "claude",
		label: blockId,
		...(area ? { area: { x: area[0], y: area[1], w: area[2], h: area[3] } } : {}),
		...extra,
	} as BlockInfo;
}

const home: MoveSession = {
	id: "home",
	name: "home",
	state: "idle",
	activeWindowId: "w1",
	windows: [
		{ id: "w1", label: "1", blockCount: 3, active: true },
		{ id: "w2", label: "2", blockCount: 1, active: false },
	],
	blocks: [
		block("a", "w1", [0, 0, 0.5, 1]),
		block("b", "w1", [0.5, 0, 0.5, 0.5]),
		block("c", "w1", [0.5, 0.5, 0.5, 0.5]),
		block("d", "w2"),
	],
};
const single: MoveSession = { id: "single", name: "single", state: "idle", activeWindowId: "w9", blocks: [block("x", "w9")] };
const main: MoveSession = { ...single, id: "main", main: true };
const peer: MoveSession = { ...single, id: "far", peerId: "p_1" };
const subject = (blockId: string, session = home) => ({ kind: "block", session, blockId }) as const;

describe("sitsAt", () => {
	const areas = areasOf(home, "w1");
	test("knows the neighbour a block is split from", () => {
		expect(sitsAt(areas, "b", { blockId: "c" }, "top")).toBe(true);
		expect(sitsAt(areas, "b", { blockId: "c" }, "bottom")).toBe(false);
		expect(sitsAt(areas, "a", { blockId: "b" }, "left")).toBe(false);
	});
	test("knows a block along a whole edge", () => {
		expect(sitsAt(areas, "a", "window", "left")).toBe(true);
		expect(sitsAt(areas, "b", "window", "top")).toBe(false);
	});
	test("leaves a picture with two readings to the server", () => {
		const columns = new Map<string, Rect>(
			["a", "b", "c"].map((id, i) => [id, { x: i / 3, y: 0, width: 1 / 3, height: 1 }]),
		);
		expect(sitsAt(columns, "b", { blockId: "c" }, "left")).toBe(false);
	});
});

describe("aimOnStage", () => {
	const stage = { width: 1000, height: 800 };
	const boxes = new Map<string, Rect>([
		["a", { x: 0, y: 0, width: 500, height: 800 }],
		["b", { x: 508, y: 0, width: 492, height: 800 }],
	]);
	test("the middle of a block swaps and its border goes beside it", () => {
		expect(aimOnStage({ x: 750, y: 400 }, stage, boxes, "a")).toEqual({ kind: "swap", blockId: "b" });
		expect(aimOnStage({ x: 560, y: 400 }, stage, boxes, "a")).toEqual({ kind: "beside", blockId: "b", side: "left" });
		expect(aimOnStage({ x: 750, y: 700 }, stage, boxes, "a")).toEqual({ kind: "beside", blockId: "b", side: "bottom" });
	});
	test("the rim of the window is its whole edge, as wide on screen when shrunk", () => {
		expect(aimOnStage({ x: 750, y: 790 }, stage, boxes, "a")).toEqual({ kind: "edge", side: "bottom" });
		expect(aimOnStage({ x: 750, y: 770 }, stage, boxes, "a", 0.5)).toEqual({ kind: "edge", side: "bottom" });
	});
	test("a window of one block has no whole edge", () => {
		const one = new Map([["b", { x: 0, y: 0, width: 1000, height: 800 }]]);
		expect(aimOnStage({ x: 5, y: 400 }, stage, one, "a")).toEqual({ kind: "beside", blockId: "b", side: "left" });
	});
	test("its own place and outside the stage are no place", () => {
		expect(aimOnStage({ x: 250, y: 400 }, stage, boxes, "a")).toEqual({ kind: "self" });
		expect(aimOnStage({ x: -1, y: 400 }, stage, boxes, "a")).toBeNull();
	});
});

describe("neighbour", () => {
	const boxes = areasOf(home, "w1");
	const px = new Map([...boxes].map(([id, r]) => [id, { x: r.x * 1000, y: r.y * 1000, width: r.width * 1000, height: r.height * 1000 }]));
	test("finds the nearest block that way, and none past the edge", () => {
		expect(neighbour(px, "b", "left")).toBe("a");
		expect(neighbour(px, "b", "bottom")).toBe("c");
		expect(neighbour(px, "a", "left")).toBeUndefined();
	});
});

test("half takes the side it is asked for", () => {
	const r = { x: 10, y: 10, width: 100, height: 200 };
	expect(half(r, "right")).toEqual({ x: 60, y: 10, width: 50, height: 200 });
	expect(half(r, "bottom", 0.4)).toEqual({ x: 10, y: 130, width: 100, height: 80 });
});

describe("judge", () => {
	const ok = (...a: Parameters<typeof judge>) => judge(...a).ok;
	test("nothing leaves the main, enters it, or crosses servers", () => {
		expect(ok(subject("x", main), { kind: "window", session: home, beforeWindowId: null }, t)).toBe(false);
		expect(judge(subject("a"), { kind: "window", session: main, beforeWindowId: null }, t).text).toBe("move.refuse.intoMain");
		expect(judge(subject("a"), { kind: "window", session: peer, beforeWindowId: null }, t).text).toBe("move.refuse.peer");
	});
	test("refuses where the block is already", () => {
		expect(ok(subject("b"), { kind: "beside", session: home, blockId: "c", side: "top" }, t)).toBe(false);
		expect(ok(subject("a"), { kind: "edge", session: home, windowId: "w1", side: "left" }, t)).toBe(false);
		expect(ok(subject("d"), { kind: "edge", session: home, windowId: "w2", side: "right" }, t)).toBe(false);
		expect(ok(subject("d"), { kind: "window", session: home, beforeWindowId: null }, t)).toBe(false);
		expect(ok(subject("x", single), { kind: "new-session" }, t)).toBe(false);
	});
	test("a block that shares its window may have one of its own", () => {
		expect(ok(subject("a"), { kind: "window", session: home, beforeWindowId: null }, t)).toBe(true);
		expect(ok(subject("a"), { kind: "new-session" }, t)).toBe(true);
	});
	test("says when the session it leaves will close, but not for a swap", () => {
		expect(judge(subject("x", single), { kind: "edge", session: home, windowId: "w1", side: "right" }, t).note).toContain("single");
		expect(judge(subject("x", single), { kind: "swap", session: home, blockId: "a" }, t).note).toBeUndefined();
	});
	test("a window is reordered or sent away, never put into another", () => {
		const w1 = { kind: "window", session: home, windowId: "w1" } as const;
		expect(ok(w1, { kind: "window", session: home, beforeWindowId: "w2" }, t)).toBe(false);
		expect(ok(w1, { kind: "window", session: home, beforeWindowId: null }, t)).toBe(true);
		expect(ok(w1, { kind: "window", session: single, beforeWindowId: null }, t)).toBe(true);
		expect(ok(w1, { kind: "swap", session: home, blockId: "d" }, t)).toBe(false);
	});
});

describe("naming", () => {
	test("blocks of one name are numbered and a shell says what it runs", () => {
		const session: MoveSession = {
			...home,
			blocks: [
				block("a", "w1", undefined, { label: undefined }),
				block("b", "w1", undefined, { label: undefined }),
				block("c", "w1", undefined, { label: undefined, agent: undefined, currentCommand: "vite" }),
				block("d", "w1", undefined, { label: undefined, agent: undefined, currentCommand: "zsh" }),
			],
		};
		const names = [...blockNames(session, t).values()];
		expect(names[0]).toEndWith(" 1");
		expect(names[1]).toEndWith(" 2");
		expect(names.slice(2)).toEqual(["vite", "session.shell"]);
	});
	test("a window goes by its own name, else its first agent", () => {
		expect(windowTitle(home, "w1", t)).toBe("a +2");
		const named = { ...home, windows: [{ id: "w1", label: "api", blockCount: 3, active: true }] };
		expect(windowTitle(named, "w1", t)).toBe("api");
	});
	test("a session that lists no windows has the one it shows", () => {
		expect(windowsOf(single).map((w) => w.id)).toEqual(["w9"]);
	});
	test("a new session is named after the block's directory", () => {
		const session = { ...single, blocks: [block("x", "w9", undefined, { currentPath: "/home/u/site/" })] };
		expect(newSessionName(subject("x", session), t)).toBe("site");
		expect(newSessionName(subject("x", single), t)).toBe("x");
	});
});

test("targetOf names only what the server needs", () => {
	expect(targetOf({ kind: "new-session" }, "site")).toEqual({ newSession: { name: "site" } });
	expect(targetOf({ kind: "swap", session: home, blockId: "a" }, "")).toEqual({ sessionId: "home", blockId: "a", side: "swap" });
});

describe("firstGoal", () => {
	test("beside a neighbour, else another window, else another session", () => {
		expect(firstGoal(home, "a", [home, single])).toMatchObject({ kind: "beside", blockId: "b" });
		expect(firstGoal(home, "d", [home, single])).toMatchObject({ kind: "beside", blockId: "a" });
		expect(firstGoal(single, "x", [main, peer, single, home])).toMatchObject({ kind: "beside", blockId: "a" });
		expect(firstGoal(single, "x", [main, peer, single])).toEqual({ kind: "new-session" });
	});
});
