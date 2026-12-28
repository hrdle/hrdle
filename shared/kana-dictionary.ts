/**
 * The keyboard's word list: what a reading not yet finished may go on to be,
 * and the other words of one that is. Made from Mozc's open dictionary by
 * `scripts/build-kana-dictionary.ts`.
 */

export const KANA_DICTIONARY = {
	/** Of the unpacked list. In its URL, so a kept copy is never read for another version's. */
	revision: "1f144d921b1c",
	/** A list of any other length is not the list: an error page unpacks too. */
	words: 100_000,
	name: "Mozc",
	source: "https://github.com/google/mozc",
	license: "BSD 3-Clause",
	/** Where a server gives the licenses of what is embedded in it (`routes/licenses.ts`). */
	licensePath: "/licenses",
} as const;

/** Unpacked between two breaths: a few milliseconds' worth on a phone, so a key pressed meanwhile is not held up. */
const LINES_AT_ONCE = 2_000;

export interface DictionaryWord {
	reading: string;
	word: string;
	/** Mozc's: how unlikely the word is, on a log scale. */
	cost: number;
}

/** The list is sorted by reading, and each line carries only what its reading does not share with the one above. */
const COST_STEP = 50;
const RADIX = 36;

/** One line per word, for words sorted by reading: shared length, rest of the reading, word (empty when it is the reading), cost. */
export function packWords(words: readonly DictionaryWord[]): string {
	let above = "";
	return words
		.map(({ reading, word, cost }) => {
			let shared = 0;
			while (shared < above.length && shared < RADIX - 1 && above[shared] === reading[shared]) shared++;
			above = reading;
			const rest = reading.slice(shared);
			return `${shared.toString(RADIX)}${rest}\t${word === reading ? "" : word}\t${Math.round(cost / COST_STEP).toString(RADIX)}`;
		})
		.join("\n");
}

/**
 * What a word longer than what was typed is put back by, as Mozc does: the
 * more of it is still to type, the less it is what was meant.
 */
function costOfRest(length: number): number {
	return length ? 500 * Math.log(50 * length) : 0;
}

export class KanaDictionary {
	private constructor(
		private readonly readings: string[],
		private readonly words: string[],
		private readonly costs: number[],
	) {}

	static async unpack(text: string, breathe: () => Promise<void> = async () => {}): Promise<KanaDictionary> {
		const readings: string[] = [];
		const words: string[] = [];
		const costs: number[] = [];
		let above = "";
		let at = 0;
		while (at < text.length) {
			for (let n = 0; n < LINES_AT_ONCE && at < text.length; n++) {
				let end = text.indexOf("\n", at);
				if (end < 0) end = text.length;
				const tab = text.indexOf("\t", at);
				const second = text.indexOf("\t", tab + 1);
				const reading = above.slice(0, Number.parseInt(text[at], RADIX)) + text.slice(at + 1, tab);
				readings.push(reading);
				words.push(text.slice(tab + 1, second) || reading);
				costs.push(Number.parseInt(text.slice(second + 1, end), RADIX) * COST_STEP);
				above = reading;
				at = end + 1;
			}
			await breathe();
		}
		return new KanaDictionary(readings, words, costs);
	}

	get size(): number {
		return this.readings.length;
	}

	/** Visits the readings from the `from`th word on, each once with the cost of its likeliest word; false once past the end. */
	visitReadings(from: number, count: number, visit: (reading: string, cost: number) => void): boolean {
		const end = Math.min(from + count, this.size);
		for (let i = from; i < end; i++) {
			if (this.readings[i] !== this.readings[i - 1]) visit(this.readings[i], this.costs[i]);
		}
		return end < this.size;
	}

	/** Where readings from `start` on begin. */
	private seek(start: string): number {
		let low = 0;
		let high = this.readings.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if (this.readings[mid] < start) low = mid + 1;
			else high = mid;
		}
		return low;
	}

	/** The words read exactly so, likeliest first. */
	exact(reading: string): string[] {
		const found: string[] = [];
		for (let i = this.seek(reading); this.readings[i] === reading; i++) found.push(this.words[i]);
		return found;
	}

	/**
	 * Words whose reading goes on from `typed`, likeliest first, and one of each
	 * reading: its others are for when it has been typed out.
	 */
	beginning(typed: string, max: number): DictionaryWord[] {
		const best: DictionaryWord[] = [];
		for (let i = this.seek(typed); i < this.readings.length && this.readings[i].startsWith(typed); i++) {
			const rest = this.readings[i].length - typed.length;
			// A reading's own words are in order of cost, so its first is its likeliest.
			if (!rest || this.readings[i] === this.readings[i - 1]) continue;
			const cost = this.costs[i] + costOfRest(rest);
			if (best.length === max && cost >= best[max - 1].cost) continue;
			let at = best.length;
			while (at > 0 && best[at - 1].cost > cost) at--;
			best.splice(at, 0, { reading: this.readings[i], word: this.words[i], cost });
			if (best.length > max) best.pop();
		}
		return best;
	}
}

