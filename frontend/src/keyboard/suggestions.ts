import { KANA_DICTIONARY, KanaDictionary } from "../../../shared/kana-dictionary";
import type { LearnedList } from "../../../shared/learned-words";
import { API_BASE, authFetch } from "../services/api";
import type { Ahead, Suggestions } from "./composer";
import { learned } from "./learned-words";

/** Words offered beyond what was typed: more would push the reading's own words off a phone's band. */
const MAX_AHEAD = 3;
/** One kana begins thousands of the dictionary's words. A learned one is offered from the first. */
const MIN_DICTIONARY_READING = 2;
/** After a failure, the next keyboard to come up waits this long before fetching again. */
const RETRY_AFTER_MS = 60_000;
/** The list is 0.8MB, on what may be a phone's connection. */
const DOWNLOAD_MS = 60_000;

let dictionary: KanaDictionary | null = null;
let loading = false;
let failedAt = Number.NEGATIVE_INFINITY;

/** Lets a key pressed meanwhile, and the frame it asks for, go first. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve));

/** Fetches the word list and unpacks it a piece at a time. Until then the band has the conversion and the learned words. */
export async function loadDictionary(): Promise<void> {
	if (dictionary || loading || performance.now() - failedAt < RETRY_AFTER_MS) return;
	loading = true;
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
	} finally {
		loading = false;
	}
}

export function suggestFrom(words: KanaDictionary | null, picked: LearnedList, reading: string): Suggestions {
	const long = [...reading].length >= MIN_DICTIONARY_READING;
	const ahead: Ahead[] = picked.beginning(reading, MAX_AHEAD).map((w) => ({ reading: w.reading, word: w.word }));
	if (words && long && ahead.length < MAX_AHEAD) {
		for (const { reading: whole, word } of words.beginning(reading, 2 * MAX_AHEAD)) {
			if (ahead.length === MAX_AHEAD) break;
			if (!ahead.some((a) => a.reading === whole || a.word === word)) ahead.push({ reading: whole, word });
		}
	}
	return {
		lead: picked.leading(reading),
		learned: picked.exact(reading),
		ahead,
		same: words && long ? words.exact(reading) : [],
	};
}

export function suggest(reading: string): Suggestions {
	return suggestFrom(dictionary, learned.list, reading);
}
