import { DAKUTEN_KEY, dakutenPresses } from "./layouts";

/**
 * How likely each press is to come next, from the characters before it. Kept
 * in memory alone, and built from word lists the keyboard has already loaded.
 */

/** The dakuten key among the presses, which are otherwise the character a tap or a flick types. */
export const DAKUTEN_PRESS = DAKUTEN_KEY[0];

/** Characters a press is judged by. A third says little more, for twelve times the memory. */
const CONTEXT = 2;
/** Stands before the first character of a word. */
const START = "^";
/** How much has to be known of a context before it outweighs the one a character shorter. */
const TRUST = 0.0005;

interface Seen {
	next: Map<string, number>;
	total: number;
	/** How much of it is a word ending there. */
	ends: number;
}

export interface WeightedWord {
	text: string;
	weight: number;
}

/** What is pressed to type `text`, each press with the text standing before it. */
export function pressesOf(text: string): { before: string; press: string }[] {
	const presses: { before: string; press: string }[] = [];
	let before = "";
	for (const c of text) {
		const forms = dakutenPresses(c);
		presses.push({ before, press: forms[0] });
		for (const form of forms.slice(0, -1)) presses.push({ before: before + form, press: DAKUTEN_PRESS });
		before += c;
	}
	return presses;
}

export class NextKey {
	private readonly seen = new Map<string, Seen>();
	/** What a word that follows another begins with. */
	private readonly after = new Map<string, number>();
	private afterTotal = 0;

	/** `follows`: also begins a word that comes right after another, without a space between. */
	add({ text, weight }: WeightedWord, follows = true): void {
		const presses = pressesOf(text);
		for (const { before, press } of presses) {
			this.at(before, (s) => {
				s.next.set(press, (s.next.get(press) ?? 0) + weight);
				s.total += weight;
			});
		}
		this.at(text, (s) => {
			s.total += weight;
			s.ends += weight;
		});
		if (!follows || !presses.length) return;
		const first = presses[0].press;
		this.after.set(first, (this.after.get(first) ?? 0) + weight);
		this.afterTotal += weight;
	}

	private at(before: string, count: (seen: Seen) => void) {
		const whole = START + before;
		for (let n = 1; n <= CONTEXT; n++) {
			// "^" alone is the start of a word, not every word's first two characters.
			if (n > whole.length) break;
			const key = whole.slice(-n);
			let seen = this.seen.get(key);
			if (!seen) {
				seen = { next: new Map(), total: 0, ends: 0 };
				this.seen.set(key, seen);
			}
			count(seen);
		}
	}

	/** How likely any of `presses` is next after `before`: 0 to 1, and 0 for all where nothing is known. */
	chance(before: string, presses: string): number {
		const whole = START + before;
		let chance = 0;
		for (const press of presses) {
			let p = this.afterTotal ? (this.after.get(press) ?? 0) / this.afterTotal : 0;
			for (let n = 1; n <= CONTEXT && n <= whole.length; n++) {
				const seen = this.seen.get(whole.slice(-n));
				if (!seen) break;
				const following = this.afterTotal ? (seen.ends * (this.after.get(press) ?? 0)) / this.afterTotal : 0;
				p = ((seen.next.get(press) ?? 0) + following + TRUST * p) / (seen.total + TRUST);
			}
			chance += p;
		}
		return chance;
	}
}
