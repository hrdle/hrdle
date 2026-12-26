import { describe, expect, it } from "bun:test";
import type { Clause } from "./clauses";
import { MozcConverter, type MozcEngine, type MozcSegment, sentencesOf } from "./mozc";

const SEGMENTS: MozcSegment[] = [
	{ reading: "しようを", candidates: ["使用を", "仕様を", "私用を"] },
	{ reading: "きめる", candidates: ["決める", "極める"] },
];
const meanwhile = { convert: async () => ["ほか"], more: async () => ["ほか", "他"] };

function engine() {
	const taught: string[] = [];
	const made: MozcEngine = {
		convert: async () => SEGMENTS,
		learn: async (clauses) => taught.push(clauses.map((c) => c.text).join("|")) > 0,
		close: () => {},
	};
	return { made, taught };
}

describe("Mozc in the page", () => {
	it("offers the sentence, then those with one clause another way", () => {
		expect(sentencesOf(SEGMENTS).map((s) => s.map((c) => c.text).join(""))).toEqual(["使用を決める", "仕様を決める", "使用を極める", "私用を決める"]);
		expect(sentencesOf([SEGMENTS[0]]).map(([c]) => c.text)).toEqual(["使用を", "仕様を", "私用を"]);
	});

	it("gives a sentence's clauses with their other writings, and none for one it did not write", async () => {
		const mozc = new MozcConverter(async () => engine().made, meanwhile, async () => []);
		await mozc.open();
		expect(await mozc.convert("しようをきめる", "")).toEqual(["使用を決める"]);
		expect(mozc.clauses("しようをきめる", "使用を決める")).toEqual([
			{ reading: "しようを", text: "使用を", writings: ["使用を", "仕様を", "私用を"] },
			{ reading: "きめる", text: "決める", writings: ["決める", "極める"] },
		]);
		expect(mozc.clauses("しようをきめる", "試用を決める")).toBeUndefined();
	});

	it("teaches what was picked before, in the order it came", async () => {
		const { made, taught } = engine();
		const known: Clause[] = [{ reading: "せいど", text: "制度" }, { reading: "せいど", text: "精度" }];
		await new MozcConverter(async () => made, meanwhile, async () => known).open();
		expect(taught).toEqual(["制度", "精度"]);
	});

	it("leaves the converting to the other until it is open, and where it does not open", async () => {
		const never = new MozcConverter(() => new Promise(() => {}), meanwhile, async () => []);
		expect(await never.convert("ほか", "")).toEqual(["ほか"]);
		const fails = new MozcConverter(() => Promise.reject(new Error("no")), meanwhile, async () => []);
		await fails.open();
		expect(await fails.more("ほか", "")).toEqual(["ほか", "他"]);
	});
});
