import { describe, expect, it } from "bun:test";
import { ALPHA_LAYOUT, CASE_KEY, DASH_KEY, type FlickKey, KANA_LAYOUT, SLASH_KEY } from "./layouts";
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
		popCenter({ key: { left: x - 40, right: x + 40, top, bottom: top + 52 }, chars: SLASH_KEY, dir: 0 }, 393);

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
