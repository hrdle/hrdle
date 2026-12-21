import { describe, expect, it } from "bun:test";
import { ALPHA_LAYOUT, CASE_KEY, DASH_KEY, type FlickKey, KANA_LAYOUT, SLASH_KEY } from "./layouts";
import { popCenter } from "./pressable";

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

describe("a key's pop-up", () => {
	const pop = (x: number, y: number, chars: readonly string[]) => ({ x, y, chars, dir: 0 });

	it("is moved in from the edges its slots would cross", () => {
		expect(popCenter(pop(33, 400, SLASH_KEY), 393, 727)).toEqual({ x: 80, y: 400 });
		expect(popCenter(pop(200, 690, SLASH_KEY), 393, 727)).toEqual({ x: 200, y: 647 });
		expect(popCenter(pop(380, 400, SLASH_KEY), 393, 727)).toEqual({ x: 313, y: 400 });
	});

	it("stays over its key where it has no slot on that side", () => {
		expect(popCenter(pop(380, 690, ["↵", "", "newline", "", ""]), 393, 727)).toEqual({ x: 380, y: 690 });
	});
});
