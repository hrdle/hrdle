import { describe, expect, it } from "bun:test";
import { clausesOf, otherWritings } from "./clauses";

const WORDS: Record<string, string[]> = { きのう: ["昨日", "機能"], しよう: ["使用", "仕様"], けんとう: ["検討"], この: ["この"] };
const words = (reading: string) => WORDS[reading] ?? [];
const split = (reading: string, text: string) => clausesOf(reading, text, words).map((c) => `${c.text}<${c.reading}>`);

describe("clauses of a conversion", () => {
	it("are a word and the hiragana after it, each with its reading", () => {
		expect(split("きーぼーどのしようをかえたいのでけんとうして", "キーボードの使用を変えたいので検討して")).toEqual([
			"キーボードの<きーぼーどの>",
			"使用を<しようを>",
			"変えたいので<かえたいので>",
			"検討して<けんとうして>",
		]);
	});

	it("find the reading of a kanji whose kana comes twice", () => {
		expect(split("このきのうのしようを", "この機能の使用を")).toEqual(["この<この>", "機能の<きのうの>", "使用を<しようを>"]);
	});

	it("keep お and ご with their word", () => {
		expect(split("かくにんをおねがいします", "確認をお願いします")).toEqual(["確認を<かくにんを>", "お願いします<おねがいします>"]);
		expect(split("ごへんかんがおおい", "ご変換が多い")).toEqual(["ご変換が<ごへんかんが>", "多い<おおい>"]);
	});

	it("give back the whole reading and text, and one piece where the two do not fit", () => {
		for (const [reading, text] of [["ろぐをみて、とめて。", "ログを見て、止めて。"], ["1かいとめて", "1回止めて"], ["あいう", "漢字か"]]) {
			const clauses = clausesOf(reading, text, words);
			expect(clauses.map((c) => c.reading).join("")).toBe(reading);
			expect(clauses.map((c) => c.text).join("")).toBe(text);
		}
		expect(clausesOf("あいう", "漢字か", words)).toHaveLength(1);
	});

	it("offer the dictionary's words before the clause's own ending", () => {
		expect(otherWritings({ reading: "しようを", text: "使用を" }, words)).toEqual(["使用を", "仕様を", "しようを", "シヨウヲ"]);
	});
});
