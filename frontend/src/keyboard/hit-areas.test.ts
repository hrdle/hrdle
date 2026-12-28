import { describe, expect, test } from "bun:test";
import { type HitKey, keyFor, spreadOf } from "./hit-areas";

/** Three keys in a row and one under the first, 80 by 52 with 5 between, as on a phone. */
const keys = (chances: Record<string, number>): HitKey<string>[] =>
	[["a", 0, 0], ["b", 85, 0], ["c", 170, 0], ["d", 0, 57]].map(([key, left, top]) => ({
		key: key as string,
		left: left as number,
		top: top as number,
		right: (left as number) + 80,
		bottom: (top as number) + 52,
		chance: chances[key as string] ?? 0,
	}));
const even = keys({ a: 1, b: 1, c: 1, d: 1 });
const sureOfB = keys({ b: 1 });

describe("which key a press is for", () => {
	test("the likelier one just past its edge, on either side", () => {
		expect(keyFor(78, 26, sureOfB)).toBe("b");
		expect(keyFor(172, 26, sureOfB)).toBe("b");
		expect(keyFor(40, 50, keys({ d: 1 }))).toBe("d");
	});

	test("the one under the finger in its middle half, however unlikely", () => {
		for (const [x, y] of [[20, 13], [60, 13], [20, 39], [60, 39], [40, 26]]) {
			for (const likely of ["b", "c", "d"]) expect(keyFor(x, y, keys({ [likely]: 1 }))).toBe("a");
		}
	});

	test("further past the edge when strong, and still never in the middle half", () => {
		const strong = spreadOf(true, true);
		expect(keyFor(74, 26, sureOfB)).toBe("a");
		expect(keyFor(74, 26, sureOfB, strong)).toBe("b");
		for (const [x, y] of [[20, 13], [60, 13], [20, 39], [60, 39]]) {
			for (const likely of ["b", "c", "d"]) expect(keyFor(x, y, keys({ [likely]: 1 }), strong)).toBe("a");
		}
	});

	test("the one under the finger everywhere, when all are as likely", () => {
		for (const k of even) {
			for (let x = k.left; x <= k.right; x += 4) {
				for (let y = k.top; y <= k.bottom; y += 4) expect(keyFor(x, y, even)).toBe(k.key);
			}
		}
	});

	test("the one under the finger with nothing known", () => {
		expect(keyFor(78, 26, keys({}))).toBe("a");
	});

	test("never one beyond the next key", () => {
		expect(keyFor(79, 26, keys({ c: 1 }))).toBe("a");
	});

	test("no key away from them, or beside only one", () => {
		expect(keyFor(300, 26, sureOfB)).toBeNull();
		expect(keyFor(253, 26, sureOfB)).toBeNull();
		expect(keyFor(82, 26, sureOfB)).toBe("b");
		expect(keyFor(-3, 54, sureOfB)).toBeNull();
	});

	test("keeps the middle half of a narrow key too", () => {
		const narrow = ["q", "w"].map((key, i) => ({ key, left: i * 29, right: i * 29 + 26, top: 0, bottom: 36, chance: i }));
		expect(keyFor(19, 18, narrow)).toBe("q");
		expect(keyFor(24, 18, narrow)).toBe("w");
	});
});
