/**
 * The words a person has picked for a reading, for the keyboard to offer ahead
 * of the dictionary's. The rules are here because both ends run them: the page
 * at once, for the next key, and the server for what is kept.
 */

import { z } from 'zod';

export const MAX_LEARNED = 2_000;
/** Longer than this is a sentence: nobody types its beginning again to get the rest, and it says more than a word does. */
export const MAX_LEARNED_READING = 16;
/** Picked this often in a row, a word goes before the conversion of its reading. */
const PICKS_TO_LEAD = 2;
/** How many changes can be taken back. */
const UNDOABLE = 50;

export interface LearnedWord {
	reading: string;
	word: string;
	/** Times picked by hand since another word of the same reading was. 0 for one that only went in as it stood. */
	picks: number;
	/** When it was last used, in ms. */
	last: number;
}

export const LearnedChangeSchema = z.object({
	/** Made by the page, to take the change back by. Says nothing of the word, since it goes in a URL. */
	id: z.string().regex(/^[\w-]{8,64}$/),
	kind: z.enum(['use', 'forget']),
	reading: z.string().regex(/^[\u3041-\u3096\u309d\u309e\u30fc]{1,16}$/),
	word: z.string().min(1).max(64).regex(/^[^\p{Cc}]+$/u),
	/** Picked by hand, rather than committed as it stood. */
	chosen: z.boolean().default(false),
});

export type LearnedChange = z.infer<typeof LearnedChangeSchema>;

export interface LearnedWords {
	words: LearnedWord[];
}

/** Whether committing `word` for `reading` says anything worth keeping. */
export function worthLearning(reading: string, word: string, chosen: boolean): boolean {
	if (!word || [...reading].length > MAX_LEARNED_READING) return false;
	// Kana that nobody picked is a particle, or a conversion that did not come.
	return chosen || word !== reading;
}

/** The learned words, most recently used first. Every change can be taken back for a while. */
export class LearnedList {
	private readonly made = new Map<string, { reading: string; before: LearnedWord[]; after: LearnedWord[] }>();

	constructor(private list: LearnedWord[] = []) {
		this.replace(list);
	}

	get words(): readonly LearnedWord[] {
		return this.list;
	}

	replace(words: readonly LearnedWord[]): void {
		this.list = [...words].sort((a, b) => b.last - a.last).slice(0, MAX_LEARNED);
	}

	apply(change: LearnedChange, now: number): void {
		const { id, kind, reading, word, chosen } = change;
		const same = this.of(reading);
		const known = same.find((w) => w.word === word);
		const others = same
			.filter((w) => w.word !== word)
			// One picked over it stops it leading, and it has to be picked twice again.
			.map((w) => (kind === 'use' && chosen ? { ...w, picks: Math.min(w.picks, PICKS_TO_LEAD - 1) } : w));
		const used = { reading, word, picks: (known?.picks ?? 0) + (chosen ? 1 : 0), last: now };
		this.put(reading, kind === 'use' ? [used, ...others] : others);
		this.made.set(id, { reading, before: same, after: this.of(reading) });
		for (const old of this.made.keys()) {
			if (this.made.size <= UNDOABLE) break;
			this.made.delete(old);
		}
	}

	/**
	 * Puts the words of the change's reading back as they were. False, and nothing
	 * done, for a change no longer known, or once the reading was used again: what
	 * was picked since would go with it.
	 */
	undo(id: string): boolean {
		const change = this.made.get(id);
		this.made.delete(id);
		if (!change) return false;
		const { reading, before, after } = change;
		const now = this.of(reading);
		const untouched =
			now.length === after.length && now.every((w, i) => w.word === after[i].word && w.picks === after[i].picks && w.last === after[i].last);
		if (!untouched) return false;
		this.put(reading, before);
		return true;
	}

	private of(reading: string): LearnedWord[] {
		return this.list.filter((w) => w.reading === reading);
	}

	clear(): void {
		this.list = [];
		this.made.clear();
	}

	private put(reading: string, words: LearnedWord[]): void {
		this.replace([...words, ...this.list.filter((w) => w.reading !== reading)]);
	}

	/** The word to put before the conversion of `reading`. */
	leading(reading: string): string | undefined {
		return this.list.find((w) => w.reading === reading && w.picks >= PICKS_TO_LEAD)?.word;
	}

	exact(reading: string): string[] {
		return this.of(reading).map((w) => w.word);
	}

	/** Words whose reading goes on from `typed`, most recently used first. */
	beginning(typed: string, max: number): LearnedWord[] {
		const found: LearnedWord[] = [];
		for (const w of this.list) {
			if (found.length === max) break;
			if (w.reading.length > typed.length && w.reading.startsWith(typed)) found.push(w);
		}
		return found;
	}

	has(reading: string, word: string): boolean {
		return this.list.some((w) => w.reading === reading && w.word === word);
	}
}
