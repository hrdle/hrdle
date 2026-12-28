import type { KeyboardMode } from "./composer";
import { ENGLISH, KANA_ENDINGS } from "./common-words";
import { NextKey } from "./next-key";
import { loadDictionary, loadedDictionary } from "./suggestions";
import type { KanaDictionary } from "../../../shared/kana-dictionary";

/** The kana and the English the next key is guessed from. Nothing typed is kept, sent or logged. */

/** Of the dictionary's log scale. Flatter than Mozc's own 500: its costs are of words in a sentence, not of how often a key is pressed. */
const COST_SCALE = 1500;
/** What is typed that is a particle or an ending, which the dictionary has none of. */
const ENDINGS_SHARE = 0.35;
/** Read between two breaths, so a key pressed meanwhile is not held up. */
const WORDS_AT_ONCE = 500;
/** Of the person's words. The rest are used too seldom to say much, and all are read in one go. */
const MAX_SENT = 500;

/** Shares out `share` over words listed most used first. */
function addRanked(to: NextKey, words: readonly string[], share: number, follows: boolean) {
	const total = words.reduce((sum, _, i) => sum + 1 / (i + 2), 0);
	words.forEach((text, i) => {
		to.add({ text, weight: share / (i + 2) / total }, follows);
	});
}

export async function kanaNextKey(words: KanaDictionary, breathe: () => Promise<void> = async () => {}): Promise<NextKey> {
	const weigh = (cost: number) => Math.exp(-cost / COST_SCALE);
	const read = async (visit: (reading: string, cost: number) => void) => {
		for (let from = 0, more = true; more; from += WORDS_AT_ONCE) {
			more = words.visitReadings(from, WORDS_AT_ONCE, visit);
			await breathe();
		}
	};
	let total = 0;
	await read((_, cost) => {
		total += weigh(cost);
	});
	const next = new NextKey();
	addRanked(next, KANA_ENDINGS, ENDINGS_SHARE, true);
	await read((text, cost) => next.add({ text, weight: ((1 - ENDINGS_SHARE) * weigh(cost)) / total }));
	return next;
}

/** `sent`: the person's own words, most used first. */
export function englishNextKey(sent: readonly string[]): NextKey {
	const next = new NextKey();
	addRanked(next, ENGLISH, sent.length ? 0.5 : 1, false);
	addRanked(next, sent.slice(0, MAX_SENT).map((w) => w.toLowerCase()), 0.5, false);
	return next;
}

let kana: NextKey | null = null;
let building = false;
let english: { sent: readonly string[]; next: NextKey } | null = null;

/** Ahead of the first letter, which would wait for it. */
export function readyEnglish(sent: readonly string[]): void {
	if (english?.sent !== sent) english = { sent, next: englishNextKey(sent) };
}

/** Until it is done, kana keys keep the edges they are drawn with. */
export async function loadNextKeys(): Promise<void> {
	if (kana || building) return;
	building = true;
	try {
		await loadDictionary();
		const words = loadedDictionary();
		if (words) kana = await kanaNextKey(words, () => new Promise((resolve) => setTimeout(resolve)));
	} finally {
		building = false;
	}
}

/** The word the next letter belongs to, or null after a digit or a sign, where a letter is no likelier than another. */
export function lettersBefore(text: string): string | null {
	const letters = /[A-Za-z]+$/.exec(text)?.[0];
	if (letters) return letters.toLowerCase();
	return /(?:^|[\s\u3041-\u30ff\u4e00-\u9fff])$/.test(text) ? "" : null;
}

/** What the reading goes on from: itself, or the Japanese right before the caret. */
export function kanaBefore(reading: string, text: string): string {
	return reading || (/[\u3041-\u30ff\u4e00-\u9fff]$/.exec(text)?.[0] ?? "");
}

/** How likely a key that types any of `presses` is next, or null with nothing to tell it from. */
export function chances(mode: KeyboardMode, reading: string, beforeCaret: string): ((presses: string) => number) | null {
	if (mode === "kana") {
		const next = kana;
		const before = kanaBefore(reading, beforeCaret);
		return next && ((presses) => next.chance(before, presses));
	}
	const before = lettersBefore(beforeCaret);
	const next = english?.next;
	return before === null || !next ? null : (presses) => next.chance(before, presses);
}
