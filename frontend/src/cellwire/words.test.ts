import { describe, expect, test } from "bun:test";
import { wordAt } from "./words";

/** Cells as the grid gives them: a wide character, then '' for its right half. */
const cells = (s: string) => [...s].flatMap((c) => (/[\u3000-\u9fff]/.test(c) ? [c, ""] : [c]));

function taken(row: string, x: number): string {
	const c = cells(row);
	const { start, end } = wordAt(c.length, x, (i) => c[i]);
	return c.slice(start, end).join("");
}

describe("wordAt", () => {
	test("a word runs to a separator, and a path is one word", () => {
		expect(taken("cd ~/repos/hrdle-wt now", 8)).toBe("~/repos/hrdle-wt");
		expect(taken('say "hello" (twice)', 6)).toBe("hello");
		expect(taken('say "hello" (twice)', 14)).toBe("twice");
	});

	test("at either end of the row", () => {
		expect(taken("one two", 0)).toBe("one");
		expect(taken("one two", 6)).toBe("two");
	});

	test("a space takes the spaces beside it", () => {
		expect(taken("a   b", 2)).toBe("   ");
	});

	test("either half of a wide character takes the word", () => {
		expect(taken("x 日本語 y", 2)).toBe("日本語");
		expect(taken("x 日本語 y", 5)).toBe("日本語");
	});
});
