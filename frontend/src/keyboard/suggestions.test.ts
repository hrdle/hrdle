import { describe, expect, test } from "bun:test";
import { KanaDictionary, packWords } from "../../../shared/kana-dictionary";
import { LearnedChangeSchema, LearnedList } from "../../../shared/learned-words";
import {
	type ComposerState,
	commit,
	enter,
	initialState,
	receiveCandidates,
	receiveMore,
	receiveSuggestions,
	space,
	typeChar,
} from "./composer";
import { LearnedStore } from "./learned-words";
import { suggestFrom } from "./suggestions";
import { termsFor } from "./terms";

const words = await KanaDictionary.unpack(
	packWords([
		{ reading: "おね", word: "尾根", cost: 5000 },
		{ reading: "おねえさん", word: "お姉さん", cost: 6000 },
		{ reading: "おねがい", word: "お願い", cost: 3000 },
		{ reading: "おねがいします", word: "お願いします", cost: 3500 },
		{ reading: "かっこ", word: "括弧", cost: 4000 },
		{ reading: "かっこ", word: "各戸", cost: 6000 },
		{ reading: "かっこいい", word: "格好いい", cost: 3000 },
		{ reading: "かって", word: "勝手", cost: 3500 },
		{ reading: "こうせい", word: "構成", cost: 3000 },
		{ reading: "こうせい", word: "公正", cost: 3500 },
		{ reading: "こうせい", word: "校正", cost: 4000 },
		{ reading: "こうせいのう", word: "高性能", cost: 4000 },
		{ reading: "はーどうぇあ", word: "ハードウェア", cost: 4000 },
		{ reading: "はーどる", word: "ハードル", cost: 3000 },
		{ reading: "ぷるだうん", word: "プルダウン", cost: 4000 },
		{ reading: "ぷるぷる", word: "プルプル", cost: 4500 },
		{ reading: "ぷるーふ", word: "プルーフ", cost: 5000 },
		{ reading: "まーじ", word: "マージ", cost: 5000 },
		{ reading: "まーじゃん", word: "麻雀", cost: 4000 },
	]),
);

function picked(...picks: [reading: string, word: string][]): LearnedList {
	const list = new LearnedList();
	picks.forEach(([reading, word], i) => {
		list.apply({ id: `change-${i}`, kind: "use", reading, word, chosen: true }, i);
	});
	return list;
}

function typed(reading: string, list = new LearnedList(), vocabulary?: string): ComposerState {
	let s = initialState("kana");
	for (const c of reading) s = typeChar(s, c, { beforeCaret: "" }).state;
	return receiveSuggestions(s, reading, suggestFrom(words, list, reading, termsFor(vocabulary)));
}

const inserted = (s: ComposerState) => enter(s).effects.find((e) => e.type === "insert");

describe("words before their reading is typed out", () => {
	test("follow the reading, three of them, and Enter still commits what was typed", () => {
		const s = typed("おね");
		expect(s.candidates).toEqual(["おね", "お願い", "お願いします", "お姉さん", "尾根", "オネ"]);
		expect(inserted(s)).toEqual({ type: "insert", text: "おね" });
	});

	test("the conversion takes the reading's place and moves nothing else", () => {
		const before = typed("おね");
		const after = receiveCandidates(before, "おね", ["お根"]);
		expect(after.candidates).toEqual(["お根", ...before.candidates.slice(1), "おね"]);
		expect(after.selected).toBe(0);
	});

	test("no place but the conversion's own types another word once it arrives, on the band already or not", () => {
		for (const list of [new LearnedList(), picked(["こうせい", "校正"]), picked(["こうせい", "校正"], ["こうせい", "校正"])]) {
			for (const found of [["構成"], ["公正", "後世"], ["校正"], ["高性能"], ["コウセイ"], ["こうせい"], ["恒星", "構成"]]) {
				const before = typed("こうせい", list);
				const after = receiveCandidates(before, "こうせい", found);
				const others = (s: ComposerState) => before.candidates.map((_, i) => (i === before.conversionAt ? "" : s.candidates[i]));
				expect(others(after)).toEqual(others(before));
				expect(after.candidates).toContain("こうせい");
				expect(after.candidates).toContain(found[0]);
			}
		}
	});

	test("a conversion that is on the band already is there twice, until a space", () => {
		const after = receiveCandidates(typed("おね"), "おね", ["尾根"]);
		expect(after.candidates).toEqual(["尾根", "お願い", "お願いします", "お姉さん", "尾根", "オネ", "おね"]);
		const spaced = space(after).state;
		expect(spaced.candidates).toEqual(["尾根", "オネ", "おね"]);
		expect(spaced.selected).toBe(1);
	});

	test("space drops them and goes through the reading's own words", () => {
		const s = space(receiveCandidates(typed("こうせい"), "こうせい", ["構成"])).state;
		expect(s.candidates).toEqual(["構成", "公正", "校正", "コウセイ", "こうせい"]);
		expect(s.selected).toBe(1);
	});

	test("one kana asks the learned words alone", () => {
		expect(typed("お").candidates).toEqual(["お", "オ"]);
		expect(typed("お", picked(["おねがいします", "お願いします"])).candidates).toEqual(["お", "お願いします", "オ"]);
	});
});

describe("terms", () => {
	const HRDLE = "Hrdle=ハードル";

	test("one is offered on the way to it, before the dictionary's and never first", () => {
		const s = typed("ぷる");
		expect(s.candidates.slice(0, 4)).toEqual(["ぷる", "PR", "プルダウン", "プルプル"]);
		expect(inserted(s)).toEqual({ type: "insert", text: "ぷる" });
		expect(enter(s).effects[1]).toMatchObject({ chosen: false });
	});

	test("typed out, it is right after the conversion, which Enter and punctuation take", () => {
		const before = typed("はーどる", undefined, HRDLE);
		expect(before.candidates.slice(0, 2)).toEqual(["はーどる", "Hrdle"]);
		const s = receiveCandidates(before, "はーどる", ["ハードル"]);
		expect(s.candidates.slice(0, 2)).toEqual(["ハードル", "Hrdle"]);
		for (const state of [before, s]) {
			const written = [enter(state), typeChar(state, "。", { beforeCaret: "" })].map((step) => step.effects[0]);
			expect(written).toEqual([written[0], written[0]]);
			expect(written[0]).not.toEqual({ type: "insert", text: "Hrdle" });
		}
	});

	test("one read as an ordinary word is not offered until typed out", () => {
		expect(typed("はーど", undefined, HRDLE).candidates).not.toContain("Hrdle");
		expect(typed("まー").candidates).not.toContain("merge");
		expect(typed("まーじ").candidates.slice(0, 3)).toEqual(["まーじ", "merge", "麻雀"]);
	});

	test("a picked word goes before it, and a picked term is learned by its whole reading", () => {
		const s = typed("ぷる", picked(["ぷるぷる", "プルプル"]));
		expect(s.candidates.slice(0, 4)).toEqual(["ぷる", "プルプル", "PR", "プルダウン"]);
		expect(commit(s, "PR").effects[1]).toMatchObject({ chosen: true, wordReading: "ぷるりく" });
	});

	test("are the session's own only in that session", () => {
		expect(typed("はーどる", undefined, HRDLE).candidates).toContain("Hrdle");
		expect(typed("はーどる").candidates).not.toContain("Hrdle");
	});

	test("take a reading as written, a kana word for its own, and nothing else", () => {
		const own = termsFor("Tailscale=テイルスケール／テール・スケール、ぬか床、ノーリーディング、Quux、Bad=abc、commit=コミット");
		expect(own.slice(0, 4)).toEqual([
			{ reading: "ているすけーる", word: "Tailscale" },
			{ reading: "てーるすけーる", word: "Tailscale" },
			{ reading: "のーりーでぃんぐ", word: "ノーリーディング" },
			{ reading: "こみっと", word: "commit" },
		]);
		expect(own.filter((t) => t.word === "commit")).toHaveLength(1);
		expect(own.map((t) => t.word)).not.toEqual(expect.arrayContaining(["Quux"]));
		expect(own.map((t) => t.word)).not.toEqual(expect.arrayContaining(["Bad"]));
	});

	test("every one can be learned", () => {
		for (const { reading, word } of termsFor()) {
			const change = { id: "change-01", kind: "use", reading, word, chosen: true };
			expect({ word, ok: LearnedChangeSchema.safeParse(change).success }).toEqual({ word, ok: true });
		}
	});

	test("one the conversion writes itself is offered on the way, and not a second time beside it", () => {
		expect(typed("えーぴー").candidates.slice(0, 2)).toEqual(["えーぴー", "API"]);
		expect(typed("えーぴーあい").candidates).not.toContain("API");
	});

	test("a kana word the dictionary has is left to it", () => {
		const s = typed("まーじ", undefined, "マージ");
		expect(s.candidates.filter((c) => c === "マージ")).toHaveLength(1);
	});
});

describe("brackets", () => {
	test("two pairs come right after the conversion, and the rest behind the ordinary words", () => {
		const s = receiveCandidates(typed("かっこ"), "かっこ", ["()"]);
		expect(s.candidates).toEqual(["()", "「」", "（）", "格好いい", "括弧", "各戸", "()", "『』", "【】", "[]", "{}", "カッコ", "かっこ"]);
	});

	test("are offered on the way, one of them where the dictionary has words", () => {
		expect(typed("かっ").candidates).toEqual(["かっ", "「」", "勝手", "格好いい", "カッ"]);
		expect(typed("かぎか").candidates).toEqual(["かぎか", "「」", "『』", "カギカ"]);
		expect(typed("かぎかっこ").candidates).toEqual(["かぎかっこ", "「」", "『』", "カギカッコ"]);
	});

	test("open when picked, learned or taken by Enter, and not when something typed took them", () => {
		const insert = (step: { effects: unknown[] }) => step.effects[0];
		const s = receiveCandidates(typed("かっこ"), "かっこ", ["()"]);
		expect(insert(commit(s, "「」"))).toEqual({ type: "insert", text: "「」", pair: true });
		expect(insert(enter(s))).toEqual({ type: "insert", text: "()", pair: true });
		expect(insert(enter(space(s).state))).toEqual({ type: "insert", text: "「」", pair: true });
		const learnt = typed("かっこ", picked(["かっこ", "『』"], ["かっこ", "『』"]));
		expect(insert(enter(learnt))).toEqual({ type: "insert", text: "『』", pair: true });
		expect(insert(typeChar(s, "。", { beforeCaret: "" }))).toEqual({ type: "insert", text: "()" });
		expect(insert(typeChar(space(s).state, "、", { beforeCaret: "" }))).toEqual({ type: "insert", text: "「」" });
	});
});

describe("more candidates after a space", () => {
	test("go before the kana, and the first of them is chosen when space had only kana", () => {
		let s = receiveCandidates(typed("おねが"), "おねが", ["お値が"]);
		s = space(s).state;
		expect(s.candidates).toEqual(["お値が", "オネガ", "おねが"]);
		s = receiveMore(s, "おねが", ["お値が", "お寝が"]);
		expect(s.candidates).toEqual(["お値が", "お寝が", "オネガ", "おねが"]);
		expect(s.candidates[s.selected]).toBe("お寝が");
	});

	test("leave what space stopped on chosen", () => {
		let s = space(typed("こうせい")).state;
		s = space(s).state;
		const chosen = s.candidates[s.selected];
		s = receiveMore(s, "こうせい", ["構成", "厚生", "恒星"]);
		expect(s.candidates[s.selected]).toBe(chosen);
		expect(s.candidates).toEqual(expect.arrayContaining(["厚生", "恒星"]));
	});
});

describe("learned words", () => {
	test("come before the dictionary's, and before the conversion once picked twice", () => {
		const once = receiveCandidates(typed("こうせい", picked(["こうせい", "校正"])), "こうせい", ["構成"]);
		expect(once.candidates.slice(0, 2)).toEqual(["構成", "校正"]);
		const twice = typed("こうせい", picked(["こうせい", "校正"], ["こうせい", "校正"]));
		expect(twice.candidates.slice(0, 2)).toEqual(["校正", "こうせい"]);
		const converted = receiveCandidates(twice, "こうせい", ["構成"]);
		expect(converted.candidates.slice(0, 2)).toEqual(["校正", "構成"]);
		expect(inserted(converted)).toEqual({ type: "insert", text: "校正" });
	});

	test("kana picked twice stays first when the conversion comes", () => {
		const s = typed("おね", picked(["おね", "おね"], ["おね", "おね"]));
		expect(receiveCandidates(s, "おね", ["お根"]).candidates[0]).toBe("おね");
	});

	test("take the places of the words run ahead, up to three", () => {
		const s = typed("おね", picked(["おねだり", "おねだり"], ["おねむ", "お眠"]));
		expect(s.candidates.slice(0, 4)).toEqual(["おね", "お眠", "おねだり", "お願い"]);
	});
});

describe("LearnedStore", () => {
	const answer = (body: unknown = {}) => Response.json(body);

	test("sends a pick and its undo in that order, and counts both at once", async () => {
		const sent: string[] = [];
		const store = new LearnedStore(async (path, init) => {
			await new Promise((r) => setTimeout(r, init?.method === "POST" ? 10 : 0));
			sent.push(`${init?.method} ${path.replace(/[0-9a-f]{24}/, "id")}`);
			return answer();
		});
		const id = store.use("おねがい", "お願い", true);
		expect(store.words().map((w) => w.word)).toEqual(["お願い"]);
		store.undo(id as string);
		expect(store.words()).toEqual([]);
		await new Promise((r) => setTimeout(r, 30));
		expect(sent).toEqual(["POST /changes", "DELETE /changes/id"]);
	});

	test("a list asked for before a pick does not undo it", async () => {
		const store = new LearnedStore(async (_path, init) => {
			await new Promise((r) => setTimeout(r, 5));
			return answer(init ? {} : { words: [] });
		});
		const loading = store.load();
		store.use("おねがい", "お願い", true);
		await loading;
		expect(store.words().map((w) => w.word)).toEqual(["お願い"]);
	});

	test("a list that cannot be read is known as such, until it is cleared", async () => {
		const store = new LearnedStore(async (_path, init) => new Response("{}", { status: init?.method === "DELETE" ? 200 : 500 }));
		await store.load();
		expect(store.failed()).toBe(true);
		await store.clear();
		expect(store.failed()).toBe(false);
	});

	test("forgets nothing here when the server did not", async () => {
		const store = new LearnedStore(async (_path, init) => new Response(null, { status: init?.method === "DELETE" ? 500 : 201 }));
		store.use("おねがい", "お願い", true);
		await expect(store.clear()).rejects.toThrow();
		expect(store.words()).toHaveLength(1);
	});
});
