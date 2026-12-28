import { describe, expect, test } from "bun:test";
import { KanaDictionary, packWords } from "../../../shared/kana-dictionary";
import { DAKUTEN_PRESS, NextKey, pressesOf } from "./next-key";
import { chances, englishNextKey, kanaBefore, kanaNextKey, lettersBefore } from "./predicted-keys";

describe("what is pressed for a word", () => {
	test("a voiced or a small kana is its plain one and the dakuten key", () => {
		expect(pressesOf("がっぱ")).toEqual([
			{ before: "", press: "か" },
			{ before: "か", press: DAKUTEN_PRESS },
			{ before: "が", press: "つ" },
			{ before: "がつ", press: DAKUTEN_PRESS },
			{ before: "がっ", press: "は" },
			{ before: "がっは", press: DAKUTEN_PRESS },
			{ before: "がっば", press: DAKUTEN_PRESS },
		]);
	});
});

describe("the next key", () => {
	test("follows from what is before it", () => {
		const next = new NextKey();
		next.add({ text: "この", weight: 3 });
		next.add({ text: "こと", weight: 1 });
		expect(next.chance("こ", "なにぬねの")).toBeGreaterThan(next.chance("こ", "たちつてと"));
		expect(next.chance("こ", "たちつてと")).toBeGreaterThan(next.chance("こ", "まみむめも"));
	});

	test("after a word is what another begins with", () => {
		const next = new NextKey();
		next.add({ text: "あい", weight: 1 });
		expect(next.chance("あい", "あ")).toBeGreaterThan(0.9);
		expect(next.chance("漢", "あ")).toBeGreaterThan(0.9);
	});

	test("is unknown with nothing to go by", () => {
		expect(new NextKey().chance("あ", "かきくけこ")).toBe(0);
	});

	test("of kana comes from the dictionary and the endings it leaves out", async () => {
		const words = [{ reading: "せってい", word: "設定", cost: 3000 }, { reading: "せつめい", word: "説明", cost: 3000 }];
		const next = await kanaNextKey(await KanaDictionary.unpack(packWords(words)));
		expect(next.chance("せつ", DAKUTEN_PRESS)).toBeGreaterThan(0.2);
		expect(next.chance("せつ", "まみむめも")).toBeGreaterThan(0.2);
		expect(next.chance("ま", "さしすせそ")).toBeGreaterThan(next.chance("ま", "はひふへほ"));
	});

	test("of English comes from common words and the person's own", () => {
		expect(englishNextKey([]).chance("th", "e")).toBeGreaterThan(0.4);
		expect(englishNextKey(["Kubectl"]).chance("ku", "b")).toBeGreaterThan(englishNextKey([]).chance("ku", "b"));
	});
});

describe("what it is guessed from", () => {
	test("is the word the caret is in", () => {
		expect(lettersBefore("git Pu")).toBe("pu");
		expect(lettersBefore("これをgi")).toBe("gi");
		for (const start of ["", "git ", "これを"]) expect(lettersBefore(start)).toBe("");
	});

	test("is nothing after a digit or a sign", () => {
		for (const text of ["12", "src/", "--"]) expect(lettersBefore(text)).toBeNull();
	});

	test("is the reading, or the Japanese before it", () => {
		expect(kanaBefore("せっ", "設定")).toBe("せっ");
		expect(kanaBefore("", "設定")).toBe("定");
		expect(kanaBefore("", "git ")).toBe("");
	});

	test("is nothing until the words are there", () => {
		expect(chances("kana", "か", "")).toBeNull();
		expect(chances("alpha", "", "gi")).toBeNull();
	});
});
