import { describe, expect, it } from "bun:test";
import {
	ALPHA_LAYOUT,
	CASE_KEY,
	DASH_KEY,
	FLICK_THRESHOLD,
	type FlickKey,
	flickDirection,
	flickSlot,
	KANA_LAYOUT,
	SLASH_KEY,
	textSlot,
	withDiagonals,
} from "./layouts";
import { POP_RADIUS, popCenter } from "./pressable";

/** Every character a set of keys types, tap and flicks. */
const typed = (keys: readonly FlickKey[]) => keys.flat().filter((c) => c !== "" && c !== CASE_KEY);

describe("the letters' keyboard", () => {
	const chars = typed([...ALPHA_LAYOUT, SLASH_KEY, DASH_KEY]);

	it("types every printable ASCII character but the space, which has a key", () => {
		const missing: string[] = [];
		for (let code = 0x21; code < 0x7f; code++) {
			const c = String.fromCharCode(code);
			if (!chars.includes(c.toLowerCase())) missing.push(c);
		}
		expect(missing.join("")).toBe("");
	});

	it("gives no character two places in the grid", () => {
		const grid = typed(ALPHA_LAYOUT);
		expect(grid.filter((c, i) => grid.indexOf(c) !== i)).toEqual([]);
		const kana = typed(KANA_LAYOUT);
		expect(kana.filter((c, i) => kana.indexOf(c) !== i)).toEqual([]);
	});
});

describe("a pressed key's guide", () => {
	const at = (x: number, top: number) =>
		popCenter({ key: { left: x - 40, right: x + 40, top, bottom: top + 52 } }, 393);

	it("stands above its key", () => {
		const { x, y } = at(200, 541);
		expect(x).toBe(200);
		expect(y + POP_RADIUS).toBeLessThan(541);
	});

	it("is moved in from the sides it would cross", () => {
		expect(at(33, 541).x - POP_RADIUS).toBeGreaterThan(0);
		expect(at(380, 541).x + POP_RADIUS).toBeLessThan(393);
	});

	it("stands beside a key with no room above it, whole and off the key", () => {
		const left = at(60, 44);
		expect(left.x - POP_RADIUS).toBeGreaterThan(100);
		expect(left.y - POP_RADIUS).toBeGreaterThan(0);
		const right = at(350, 44);
		expect(right.x + POP_RADIUS).toBeLessThan(310);
		expect(right.y - POP_RADIUS).toBeGreaterThan(0);
	});
});

describe("diagonal flicks", () => {
	const key = (center: string) => withDiagonals(KANA_LAYOUT.find((k) => k[0] === center) as FlickKey);
	const slot = (dx: number, dy: number, chars: readonly string[]) => flickSlot(dx, dy, FLICK_THRESHOLD, chars);

	it("puts one mark on each diagonal: up-right handakuten, down-right dakuten, down-left small", () => {
		const diagonals = Object.fromEntries(KANA_LAYOUT.map((k) => [k[0], withDiagonals(k).slice(5).join("|")]));
		expect(diagonals).toMatchObject({
			あ: "||ゔ|ぁ",
			か: "||が|",
			さ: "||ざ|",
			た: "||だ|っ",
			な: "|||",
			は: "|ぱ|ば|",
			や: "|||ゃ",
			わ: "|||ゎ",
			"、": "|||",
		});
	});

	it("takes a long, even travel for a diagonal", () => {
		expect(slot(30, 30, key("か"))).toBe(7);
		expect(slot(-30, 30, key("た"))).toBe(8);
		expect(slot(30, -30, key("は"))).toBe(6);
	});

	it("leaves a short or a leaning one to the four directions", () => {
		expect(slot(20, 21, key("か"))).toBe(4);
		expect(slot(60, 28, key("か"))).toBe(3);
		expect(slot(-28, 60, key("た"))).toBe(4);
	});

	it("goes where it mostly went on a diagonal the key has nothing on", () => {
		expect(slot(-30, 32, key("か"))).toBe(4);
		expect(slot(-32, -30, key("か"))).toBe(1);
	});

	it("changes nothing for a key without diagonals", () => {
		for (let dx = -60; dx <= 60; dx += 5)
			for (let dy = -60; dy <= 60; dy += 5)
				expect(slot(dx, dy, KANA_LAYOUT[1])).toBe(flickDirection(dx, dy));
	});
});

describe("a flick on a key of kana or letters", () => {
	const key = KANA_LAYOUT[2];
	const slot = (dx: number, dy: number, now: 0 | 1 | 2 | 3 | 4 = 0) => textSlot(dx, dy, FLICK_THRESHOLD, key, now);
	it("takes less upwards, and a tap that wanders is still a tap", () => {
		expect(slot(0, -12)).toBe(2);
		expect(slot(6, -13)).toBe(2);
		expect(slot(3, -10)).toBe(0);
		expect(slot(10, -12)).toBe(0);
		expect(slot(-14, 0)).toBe(0);
		expect(slot(0, 14)).toBe(0);
	});
	it("stays made while the thumb comes back, until it is where it began", () => {
		expect(slot(2, -10, 2)).toBe(2);
		expect(slot(-10, 0, 1)).toBe(1);
		expect(slot(0, 10, 4)).toBe(4);
		expect(slot(0, -6, 2)).toBe(0);
		expect(slot(0, 12, 2)).toBe(0);
	});
	it("changes its mind as before", () => {
		expect(slot(25, 0, 2)).toBe(3);
	});
});
