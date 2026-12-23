import { SPELLINGS, parseVocabularyEntry, sessionPromptTerms } from "../../../shared/stt-vocabulary";
import { MAX_LEARNED_READING } from "../../../shared/learned-words";
import { PAIRS } from "./pairs";

/** A word written otherwise than it is said, found by how it is said. */
export interface Term {
	/** In hiragana, as it is typed. */
	reading: string;
	word: string;
	/** The conversion writes it once the reading is typed out. */
	converted?: true;
	/**
	 * Two brackets, asked for by name: offered on the way although かっこ is an
	 * ordinary reading too, and typed out right after the conversion or behind
	 * the reading's ordinary words.
	 */
	pair?: "front" | "back";
}

/**
 * Development terms people write in letters in the middle of a Japanese
 * sentence. Left out: words mostly written in katakana (ログ, バグ, タグ),
 * whose short readings also begin ordinary words.
 */
const COMMON: ReadonlyArray<readonly [word: string, ...readings: string[]]> = [
	["PR", "ぷるりく", "ぷるりくえすと"],
	["commit", "こみっと"],
	["push", "ぷっしゅ"],
	["merge", "まーじ"],
	["branch", "ぶらんち"],
	["rebase", "りべーす"],
	["main", "めいん"],
	["diff", "でぃふ"],
	["worktree", "わーくつりー"],
	["review", "れびゅー"],
	["release", "りりーす"],
	["deploy", "でぷろい"],
	["build", "びるど"],
	["test", "てすと"],
	["lint", "りんと"],
	["workflow", "わーくふろー"],
	["README", "りーどみー"],
	["CLAUDE.md", "くろーどえむでぃー"],
	["Markdown", "まーくだうん"],
	["API", "あぴ"],
	["ID", "あいでぃー"],
	["JSON", "じぇいそん", "じぇーそん"],
	["WebSocket", "うぇぶそけっと"],
	["Rust", "らすと"],
	["React", "りあくと"],
	["npm", "えぬぴーえむ"],
	["VS Code", "ぶいえすこーど"],
	["tmux", "てぃーまっくす"],
	["cron", "くろん", "くーろん"],
	["Cloudflare", "くらうどふれあ"],
];

/**
 * The ones the conversion model writes by itself, whatever comes before them
 * (each measured after four different phrases). Offered on the way to the
 * reading only: typed out, the conversion has the word, and it would stand
 * there twice.
 */
const CONVERTED: ReadonlyArray<readonly [word: string, ...readings: string[]]> = [
	["Git", "ぎっと"],
	["GitHub", "ぎっとはぶ"],
	["CLI", "しーえるあい"],
	["SDK", "えすでぃーけー"],
	["UI", "ゆーあい"],
	["CI", "しーあい"],
	["AI", "えーあい"],
	["LLM", "えるえるえむ"],
	["MCP", "えむしーぴー"],
	["URL", "ゆーあーるえる"],
	["HTML", "えいちてぃーえむえる"],
	["CSS", "しーえすえす"],
	["SQL", "えすきゅーえる"],
	["SSH", "えすえすえいち"],
	["PDF", "ぴーでぃーえふ"],
	["TypeScript", "たいぷすくりぷと"],
	["JavaScript", "じゃばすくりぷと"],
	["Python", "ぱいそん"],
	["Node.js", "のーどじぇいえす"],
	["Docker", "どっかー"],
	["Linux", "りなっくす"],
	["Android", "あんどろいど"],
	["iPhone", "あいふぉん", "あいふぉーん"],
	["Chrome", "くろーむ"],
	["Slack", "すらっく"],
	["API", "えーぴーあい"],
	["PR", "ぴーあーる"],
];

/** Kana alone: such a word says how it is read. */
const KANA_WORD = /^[\u3041-\u3096\u30a1-\u30f6ー・]+$/;
/** From two kana, as every word but a learned one, and no longer than can be learned. */
const READING = new RegExp(`^[\\u3041-\\u3096ー]{2,${MAX_LEARNED_READING}}$`);

/** The kana a reading is typed in, or null for one that is not kana or cannot be a term's. */
function typedAs(spoken: string): string | null {
	const kana = spoken
		.replace(/[\s・]/g, "")
		.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
	return READING.test(kana) ? kana : null;
}

const keyOf = (reading: string, word: string) => `${reading} ${word.toLowerCase()}`;
const convertedKeys = new Set(CONVERTED.flatMap(([word, ...readings]) => readings.map((r) => keyOf(r, word))));

/**
 * `()` is behind because the conversion of かっこ is `()` more often than not:
 * in front it would stand there twice, and to take it off once the conversion
 * is back would move the places after it.
 */
const BRACKETS: readonly Term[] = [
	...PAIRS.map((word, i): Term => ({ reading: "かっこ", word, pair: i < 2 ? "front" : "back" })),
	...["「」", "『』"].map((word): Term => ({ reading: "かぎかっこ", word, pair: "front" })),
];

function listTerms(vocabulary: string | undefined): Term[] {
	const found = new Map<string, Term>();
	const add = (word: string, readings: readonly string[]) => {
		for (const spoken of readings) {
			const reading = typedAs(spoken);
			if (!reading) continue;
			const key = keyOf(reading, word);
			if (!found.has(key)) found.set(key, { reading, word, ...(convertedKeys.has(key) && { converted: true as const }) });
		}
	};
	const own = sessionPromptTerms(vocabulary).map(parseVocabularyEntry);
	for (const { written, readings } of own) {
		if (!written) continue;
		add(written, readings.length === 0 && KANA_WORD.test(written) ? [written] : readings);
	}
	for (const [spoken, written] of SPELLINGS) add(written, [spoken]);
	for (const [word, ...readings] of [...COMMON, ...CONVERTED]) add(word, readings);
	return [...found.values(), ...BRACKETS];
}

let last: { vocabulary: string | undefined; terms: Term[] } | null = null;

/**
 * The terms to offer in a session with this vocabulary (`hrdle stt-prompt`),
 * its own before the names speech to text knows everywhere and the common ones.
 * One written in letters without a reading is left out: nothing says how it
 * would be typed. Kept for the last vocabulary, since every key asks.
 */
export function termsFor(vocabulary?: string): readonly Term[] {
	if (last?.vocabulary !== vocabulary || !last) last = { vocabulary, terms: listTerms(vocabulary) };
	return last.terms;
}
