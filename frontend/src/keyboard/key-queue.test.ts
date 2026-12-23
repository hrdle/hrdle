import { describe, expect, test } from "bun:test";
import {
	type ComposerState,
	type Step,
	backspace,
	commit,
	enter,
	initialState,
	newline,
	receiveCandidates,
	receiveMore,
	receiveSuggestions,
	setMode,
	space,
	typeChar,
} from "./composer";
import { KanaDictionary, packWords } from "../../../shared/kana-dictionary";
import { LearnedList } from "../../../shared/learned-words";
import { KeyQueue } from "./key-queue";
import { suggestFrom } from "./suggestions";

const WORDS: Record<string, string> = { かくにん: "確認", しゅうせい: "修正" };
const MORE = ["確認", "核人", "書くにん"];

interface Converting {
	best?: Record<string, string>;
	more?: string[];
	suggest?: (reading: string) => ReturnType<typeof suggestFrom>;
}

/** A keyboard over a field that is a string, whose conversions are answered by hand. */
function keyboard(waitMs?: number, { best = WORDS, more = MORE, suggest }: Converting = {}) {
	let state: ComposerState = initialState("kana");
	let text = "";
	const log: string[] = [];
	let ahead: ComposerState | null = null;
	let pending: { reading: string; done: Promise<void>; answer: () => void } | null = null;
	/** The answer last asked for, waited on or not. */
	let asked: (() => void) | null = null;
	const run = (step: Step, waited = false) => {
		state = step.state;
		for (const e of step.effects) {
			if (e.type === "insert") text += e.text;
			else if (e.type === "delete") text = [...text].slice(0, -1).join("");
			else if (e.type === "submit") log.push(`sent ${text}`);
			else if (e.type === "convert" || e.type === "more") {
				const { reading } = e;
				const found = e.type === "more" ? more : best[reading] ? [best[reading]] : [];
				if (e.type === "convert" && suggest) state = receiveSuggestions(state, reading, suggest(reading));
				let resolve = () => {};
				const done = new Promise<void>((r) => {
					resolve = r;
				});
				const entry = {
					reading,
					done,
					answer: () => {
						state = (e.type === "more" ? receiveMore : receiveCandidates)(state, reading, found);
						if (pending === entry) pending = null;
						resolve();
					},
				};
				asked = entry.answer;
				if (e.type === "convert" || waited) pending = entry;
			}
		}
	};
	const queue = new KeyQueue(
		{
			state: () => state,
			beforeCaret: () => text,
			run,
			pending: () => (state.reading && pending?.reading === state.reading ? pending.done : null),
			onAhead: (a) => {
				ahead = a;
			},
		},
		waitMs,
	);
	return {
		queue,
		log,
		type: (chars: string) => {
			for (const c of chars) queue.press({ step: (s, f) => typeChar(s, c, f) });
		},
		enter: () => queue.press({ step: enter, once: "enter" }),
		send: () => queue.press({ step: (s) => commit(s), after: () => log.push(`sent ${text}`), once: "send" }),
		answer: async () => {
			asked?.();
			asked = null;
			await Bun.sleep(0);
		},
		/** The answer to the conversion last asked for, to be given later. */
		hold: () => asked ?? (() => {}),
		text: () => text,
		state: () => state,
		ahead: () => ahead,
	};
}

describe("a commit before its conversion is back", () => {
	const commits: [string, (k: ReturnType<typeof keyboard>) => void, string][] = [
		["、", (k) => k.type("、"), "確認、"],
		["。", (k) => k.type("。"), "確認。"],
		["？", (k) => k.type("？"), "確認？"],
		["a symbol", (k) => k.type("（"), "確認（"],
		["@", (k) => k.type("@"), "確認@"],
		["a newline", (k) => k.queue.press({ step: newline }), "確認\n"],
		["the switch to letters", (k) => k.queue.press({ step: (s) => setMode(s, "alpha") }), "確認"],
		["the system key", (k) => k.queue.press({ step: (s) => commit(s), after: () => k.log.push("system") }), "確認"],
		["Enter", (k) => k.enter(), "確認"],
	];
	for (const [name, press, expected] of commits) {
		test(`${name} waits for it`, async () => {
			const k = keyboard();
			k.type("かくにん");
			press(k);
			expect(k.text()).toBe("");
			expect(k.log).toEqual([]);
			await k.answer();
			expect(k.text()).toBe(expected);
			expect(k.log).toEqual(name === "the system key" ? ["system"] : []);
		});
	}

	test("what is typed meanwhile follows in order, and its own commit waits too", async () => {
		const k = keyboard();
		k.type("かくにん、しゅうせいい");
		k.queue.press({ step: backspace });
		k.type("。");
		k.queue.press({ after: () => k.log.push(`arrow after ${k.text()}`) });
		expect(k.text()).toBe("");
		await k.answer();
		expect(k.text()).toBe("確認、");
		expect(k.state().reading).toBe("しゅうせい");
		await k.answer();
		expect(k.text()).toBe("確認、修正。");
		expect(k.log).toEqual(["arrow after 確認、修正。"]);
	});

	test("the keys show the mode the next press is typed in", async () => {
		const k = keyboard();
		k.type("かくにん@");
		expect(k.ahead()?.mode).toBe("alpha");
		k.queue.press({ step: backspace });
		expect(k.ahead()?.mode).toBe("kana");
		await k.answer();
		expect(k.ahead()).toBeNull();
		expect(k.text()).toBe("確認");
	});

	test("without an answer it goes on with the kana", async () => {
		const k = keyboard(20);
		k.type("かくにん、");
		await Bun.sleep(60);
		expect(k.text()).toBe("かくにん、");
		// The answer that comes after all changes nothing.
		await k.answer();
		expect(k.text()).toBe("かくにん、");
	});

	test("Enter pressed again while it waits does not send, and one pressed after another key does", async () => {
		const k = keyboard();
		k.type("かくにん");
		k.enter();
		k.enter();
		await k.answer();
		expect(k.text()).toBe("確認");
		expect(k.log).toEqual([]);
		k.type("しゅうせい。");
		k.enter();
		await k.answer();
		expect(k.log).toEqual(["sent 確認修正。"]);
	});

	test("a candidate chosen with space among the converted ones is taken as it stands", async () => {
		const k = keyboard();
		k.type("かくにん");
		await k.answer();
		k.queue.press({ step: space });
		k.type("、");
		expect(k.text()).toBe("カクニン、");
	});

	test("space before the conversion is back chooses among what it brings", async () => {
		const k = keyboard();
		k.type("かくにん");
		k.queue.press({ step: space });
		k.queue.press({ step: space });
		k.type("、");
		expect(k.text()).toBe("");
		await k.answer();
		// The first space asked for more, and the second goes through those.
		expect(k.text()).toBe("");
		await k.answer();
		expect(k.text()).toBe("書くにん、");
	});

	test("space waits no longer than a commit, and not twice for the same answer", async () => {
		const k = keyboard(20);
		k.type("かくにん");
		k.queue.press({ step: space });
		k.queue.press({ step: space });
		expect(k.state().spaces).toBe(0);
		await Bun.sleep(60);
		expect(k.state().spaces).toBe(2);
		k.queue.press({ step: space });
		expect(k.state().spaces).toBe(3);
	});

	test("a candidate picked while space waits is the word, with no space after it", async () => {
		const k = keyboard();
		k.type("かくにん");
		k.queue.press({ step: space });
		k.queue.press({ step: space });
		k.type("、");
		k.queue.pick(commit(k.state(), "カクニン"));
		await k.answer();
		expect(k.text()).toBe("カクニン、");
	});

	test("a send button waits like Enter, and pressed again, or with Enter after it, sends once", async () => {
		const k = keyboard();
		k.type("かくにん");
		k.enter();
		k.send();
		k.send();
		k.enter();
		expect(k.log).toEqual([]);
		await k.answer();
		expect(k.log).toEqual(["sent 確認"]);
	});

	test("an answer that comes after its time does not end the next wait", async () => {
		const k = keyboard(30);
		k.type("かくにん");
		const late = k.hold();
		k.type("、しゅうせい。");
		await Bun.sleep(45);
		expect(k.text()).toBe("かくにん、");
		late();
		await Bun.sleep(0);
		expect(k.text()).toBe("かくにん、");
		await k.answer();
		expect(k.text()).toBe("かくにん、修正。");
	});

	test("a key that fails does not hold up the ones behind it", async () => {
		const k = keyboard();
		k.type("かくにん、");
		k.queue.press({
			after: () => {
				throw new Error("no");
			},
		});
		k.type("。");
		await k.answer();
		expect(k.text()).toBe("確認、。");
	});

	test("a candidate picked while it waits is the word, and Enter does not send it", async () => {
		const k = keyboard();
		k.type("かくにん、");
		k.queue.pick(commit(k.state(), "カクニン"));
		expect(k.text()).toBe("カクニン、");
		k.type("かくにん");
		k.enter();
		k.queue.pick(commit(k.state(), "カクニン"));
		await k.answer();
		expect(k.text()).toBe("カクニン、カクニン");
		expect(k.log).toEqual([]);
	});

	test("finished early, all of it goes in at once; dropped, none of it", async () => {
		const k = keyboard();
		k.type("かくにん、あ");
		k.queue.finish();
		expect(k.text()).toBe("かくにん、");
		expect(k.state().reading).toBe("あ");
		const other = keyboard();
		other.type("かくにん、あ");
		other.queue.drop();
		await other.answer();
		expect(other.text()).toBe("");
	});
});

const words = await KanaDictionary.unpack(
	packWords([
		{ reading: "おね", word: "尾根", cost: 5000 },
		{ reading: "おねえさん", word: "お姉さん", cost: 6000 },
		{ reading: "おねがい", word: "お願い", cost: 3000 },
		{ reading: "おねがいします", word: "お願いします", cost: 3500 },
		{ reading: "こうせい", word: "構成", cost: 3000 },
		{ reading: "こうせい", word: "公正", cost: 3500 },
		{ reading: "こうせい", word: "校正", cost: 4000 },
		{ reading: "こうせいのう", word: "高性能", cost: 4000 },
	]),
);

describe("space chooses the same word before the answers are back as after", () => {
	const cases: [name: string, reading: string, picks: string[], best: string, more: string[], first: string[]][] = [
		["a learned word that leads", "こうせい", ["校正", "校正"], "構成", ["構成", "厚生", "恒星"], ["校正", "構成", "公正", "厚生"]],
		["a learned word", "こうせい", ["校正"], "構成", ["構成", "厚生", "恒星"], ["構成", "校正", "公正", "厚生"]],
		["words of the same reading", "こうせい", [], "構成", ["構成", "厚生", "恒星"], ["構成", "公正", "校正", "厚生"]],
		["a conversion that is none of those", "こうせい", [], "厚生", ["厚生", "恒星"], ["厚生", "構成", "公正", "校正", "恒星"]],
		["words that run ahead", "おね", [], "尾根", ["尾根", "お寝", "御根", "小根"], ["尾根", "お寝", "御根", "小根", "オネ", "おね"]],
		["kana alone", "おねが", [], "お値が", ["お値が", "お寝が", "御値が", "尾値が"], ["お値が", "お寝が", "御値が", "尾値が", "オネガ", "おねが"]],
		["no other candidates", "おねが", [], "お値が", [], ["お値が", "オネガ", "おねが"]],
		["no conversion", "おねが", [], "", [], ["おねが", "オネガ"]],
	];
	for (const [name, reading, picks, best, more, first] of cases) {
		test(name, async () => {
			const list = new LearnedList();
			picks.forEach((word, i) => {
				list.apply({ id: `change-${i}`, kind: "use", reading, word, chosen: true }, i);
			});
			const open = () => keyboard(undefined, { best: { [reading]: best }, more, suggest: (r) => suggestFrom(words, list, r) });
			for (let spaces = 0; spaces <= 9; spaces++) {
				const seen = open();
				seen.type(reading);
				await seen.answer();
				for (let i = 0; i < spaces; i++) {
					seen.queue.press({ step: space });
					await seen.answer();
				}
				seen.type("、");
				if (spaces < first.length) expect(seen.text()).toBe(`${first[spaces]}、`);

				const fast = open();
				fast.type(reading);
				for (let i = 0; i < spaces; i++) fast.queue.press({ step: space });
				fast.type("、");
				expect(fast.text()).toBe("");
				await fast.answer();
				await fast.answer();
				expect(fast.text()).toBe(seen.text());

				// Between the two answers, with the rest pressed while more are awaited.
				const between = open();
				between.type(reading);
				if (spaces > 0) between.queue.press({ step: space });
				await between.answer();
				for (let i = 1; i < spaces; i++) between.queue.press({ step: space });
				between.type("、");
				await between.answer();
				expect(between.text()).toBe(seen.text());
			}
		});
	}
});
