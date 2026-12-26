import { toKatakana } from "../../../shared/kana-kanji";

/** A piece of a conversion, and what of the reading it was written from. */
export interface Clause {
	reading: string;
	text: string;
	/** Its other ways to be written, where the converter gave them. */
	writings?: readonly string[];
	/** Written so by hand. */
	fixed?: boolean;
}

const toHiragana = (s: string) => s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const isHiragana = (c: string) => /[\u3041-\u3096]/.test(c);
/** Written as it is read, but for the kind of kana. */
const isKana = (c: string) => /[\u3041-\u3096\u30a1-\u30f6\u30fc]/.test(c);
const isMark = (c: string) => /[\p{P}\p{S}]/u.test(c);
/** No word begins with one of these. */
const NEVER_FIRST = /^[んっゃゅょぁぃぅぇぉー]/;
/** Most kanji are read with about this many kana. */
const KANA_PER_KANJI = 1.9;
/** The longest reading of one character, as in 承る. */
const MOST_PER_KANJI = 5;

interface Run {
	text: string;
	kana: boolean;
}

function runsOf(text: string): Run[] {
	const runs: Run[] = [];
	for (const c of text) {
		const kana = isKana(c) || isMark(c);
		const last = runs.at(-1);
		if (last?.kana === kana) last.text += c;
		else runs.push({ text: c, kana });
	}
	return runs;
}

/**
 * What of `reading` each run of `text` was written from, or null where the two
 * do not fit. Kana stands for itself; what is between is the kanji's. The kana
 * may fit in several places, and then the one with likelier readings is it:
 * those `words` has, or else those about as long as such a word's.
 */
function align(reading: string, runs: readonly Run[], words: (reading: string) => readonly string[]): string[] | null {
	const plain = toHiragana(reading);
	const known = new Map<string, { cost: number; readings: string[] } | null>();
	const from = (at: number, run: number): { cost: number; readings: string[] } | null => {
		if (run === runs.length) return at === plain.length ? { cost: 0, readings: [] } : null;
		const key = `${at}:${run}`;
		const seen = known.get(key);
		if (seen !== undefined) return seen;
		const { text, kana } = runs[run];
		let best: { cost: number; readings: string[] } | null = null;
		const take = (length: number, cost: number) => {
			const rest = from(at + length, run + 1);
			if (rest && (!best || cost + rest.cost < best.cost)) {
				best = { cost: cost + rest.cost, readings: [reading.slice(at, at + length), ...rest.readings] };
			}
		};
		if (kana) {
			if (plain.startsWith(toHiragana(text), at)) take(text.length, 0);
		} else {
			const size = [...text].length;
			for (let n = 1; n <= Math.min(size * MOST_PER_KANJI, plain.length - at); n++) {
				const piece = plain.slice(at, at + n);
				if (NEVER_FIRST.test(piece)) break;
				if (words(piece).includes(text)) take(n, 0);
				else take(n, 0.5 + (n / size - KANA_PER_KANJI) ** 2);
			}
		}
		known.set(key, best);
		return best;
	};
	return from(0, 0)?.readings ?? null;
}

/**
 * A conversion in the pieces a person would put right one at a time: a word
 * and the hiragana after it. One piece when it cannot be told what was written
 * from what.
 */
export function clausesOf(reading: string, text: string, words: (reading: string) => readonly string[] = () => []): Clause[] {
	const runs = runsOf(text);
	const readings = align(reading, runs, words);
	if (!readings) return [{ reading, text }];
	// Character by character through the kana, so that a clause can begin in the middle of a run.
	const pieces = runs.flatMap((run, i) =>
		run.kana ? [...run.text].map((c, k) => ({ text: c, reading: readings[i][k] ?? "" })) : [{ text: run.text, reading: readings[i] }],
	);
	const clauses: Clause[] = [];
	pieces.forEach((piece, i) => {
		const last = clauses.at(-1);
		const before = pieces[i - 1]?.text;
		// お and ご are of the word they are put before.
		const polite = /^[おご]$/.test(piece.text) && i > 0 && !!pieces[i + 1] && !isKana(pieces[i + 1].text) && !isMark(pieces[i + 1].text);
		const begins = !isHiragana(piece.text) && !isMark(piece.text) && (isHiragana(before ?? "") || isMark(before ?? ""));
		const afterPolite = !!last && /^[おご]$/.test(last.text);
		if (!last || polite || (begins && !afterPolite)) clauses.push({ ...piece });
		else {
			last.text += piece.text;
			last.reading += piece.reading;
		}
	});
	return clauses;
}

/** The hiragana a clause ends with: its particle, or the end of its verb. */
const tailOf = (text: string) => /[\u3041-\u3096]*$/.exec(text)?.[0] ?? "";

/**
 * Other ways to write a clause: the dictionary's words for all of it, then for
 * what is before the kana at its end, then its kana.
 */
export function otherWritings(clause: Clause, words: (reading: string) => readonly string[]): string[] {
	const { reading, text } = clause;
	const tail = tailOf(text);
	const stem = tail && toHiragana(reading).endsWith(tail) ? reading.slice(0, reading.length - tail.length) : "";
	return [...new Set([text, ...words(reading), ...(stem ? words(stem).map((w) => w + tail) : []), reading, toKatakana(reading)])];
}
