import { KANA_DICTIONARY, KanaDictionary } from "../../../shared/kana-dictionary";
import type { LearnedList } from "../../../shared/learned-words";
import { API_BASE, authFetch } from "../services/api";
import type { Ahead, Suggestions } from "./composer";
import { learned } from "./learned-words";
import { type Term, termsFor } from "./terms";

/** Words offered beyond what was typed: more would push the reading's own words off a phone's band. */
const MAX_AHEAD = 3;
/** One kana begins thousands of the dictionary's words. A learned one is offered from the first. */
const MIN_DICTIONARY_READING = 2;
/** Terms offered for a reading typed out: more would push away what follows them. */
const MAX_TERMS = 2;
/** After a failure, the next keyboard to come up waits this long before fetching again. */
const RETRY_AFTER_MS = 60_000;
/** The list is 0.8MB, on what may be a phone's connection. */
const DOWNLOAD_MS = 60_000;

let dictionary: KanaDictionary | null = null;
let loading: Promise<void> | null = null;
let failedAt = Number.NEGATIVE_INFINITY;

/** Lets a key pressed meanwhile, and the frame it asks for, go first. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve));

/** Fetches the word list and unpacks it a piece at a time. Until then the band has the conversion and the learned words. */
export function loadDictionary(): Promise<void> {
	if (dictionary || (!loading && performance.now() - failedAt < RETRY_AFTER_MS)) return Promise.resolve();
	loading ??= fetchDictionary().finally(() => {
		loading = null;
	});
	return loading;
}

async function fetchDictionary(): Promise<void> {
	try {
		const res = await authFetch(
			`${API_BASE}/api/keyboard/dictionary?rev=${KANA_DICTIONARY.revision}`,
			{ priority: "low" },
			DOWNLOAD_MS,
		);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const unpacked = await KanaDictionary.unpack(await res.text(), breathe);
		if (unpacked.size !== KANA_DICTIONARY.words) throw new Error(`${unpacked.size} words`);
		dictionary = unpacked;
		console.log(`keyboard: ${dictionary.size} words to suggest`);
	} catch (err) {
		failedAt = performance.now();
		console.warn("keyboard: the word list did not load:", err);
	}
}

/**
 * The terms of a reading typed out, and those it may go on to be. The latter
 * are offered only from half their reading on, and not at all while it is an
 * ordinary word's too (はーどる): then typing it out is what asks for it.
 */
function findTerms(terms: readonly Term[], words: KanaDictionary | null, typed: string) {
	const exact: string[] = [];
	const pairs: string[] = [];
	const ahead: Ahead[] = [];
	for (const { reading, word, converted, pair } of terms) {
		if (!reading.startsWith(typed)) continue;
		const ordinary = words?.exact(reading) ?? [];
		if (reading === typed) {
			if (pair) (pair === "front" ? exact : pairs).push(word);
			// One the dictionary has too is on the band as a word of its own.
			else if (exact.length < MAX_TERMS && !converted && !ordinary.includes(word)) exact.push(word);
		} else if ((pair || ordinary.length === 0) && typed.length * 2 >= reading.length) {
			ahead.push({ reading, word });
		}
	}
	return { exact, pairs, ahead };
}

export function suggestFrom(
	words: KanaDictionary | null,
	picked: LearnedList,
	reading: string,
	terms: readonly Term[] = [],
): Suggestions {
	const long = [...reading].length >= MIN_DICTIONARY_READING;
	const ahead: Ahead[] = picked.beginning(reading, MAX_AHEAD).map((w) => ({ reading: w.reading, word: w.word }));
	const found = findTerms(terms, words, reading);
	const add = (more: readonly Ahead[], max: number, readingsOnce = false) => {
		for (const a of more) {
			if (ahead.length >= max) break;
			if (!ahead.some((b) => b.word === a.word || (readingsOnce && b.reading === a.reading))) ahead.push(a);
		}
	};
	if (long) {
		// One before the dictionary's: it takes a place an ordinary word would have had.
		add(found.ahead, Math.min(ahead.length + 1, MAX_AHEAD));
		if (words && ahead.length < MAX_AHEAD) {
			const further = words.beginning(reading, 2 * MAX_AHEAD).map((w) => ({ reading: w.reading, word: w.word }));
			add(further, MAX_AHEAD, true);
		}
		add(found.ahead, MAX_AHEAD);
	}
	return {
		lead: picked.leading(reading),
		learned: picked.exact(reading),
		terms: found.exact,
		pairs: found.pairs,
		ahead,
		same: words && long ? words.exact(reading) : [],
	};
}

export const loadedDictionary = (): KanaDictionary | null => dictionary;

/** The dictionary's words of a reading, likeliest first. */
export const dictionaryWords = (reading: string): readonly string[] => dictionary?.exact(reading) ?? [];

/** `vocabulary` is that of the session typed into, as `hrdle stt-prompt` keeps it. */
export function suggest(reading: string, vocabulary?: string): Suggestions {
	return suggestFrom(dictionary, learned.list, reading, termsFor(vocabulary));
}
