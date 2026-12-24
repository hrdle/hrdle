/**
 * The English words a person writes among their Japanese, counted from what
 * they have sent, for the keyboard to offer after a letter or two.
 */

export interface EnglishWords {
	/** Most used first, each as it is most often written. */
	words: string[];
}

/** A word as typed so far, at the end of `text`; a Japanese character ends one as a space does. */
export function englishWordAt(text: string): string {
	return /(?<![A-Za-z0-9_.-])[A-Za-z][A-Za-z0-9_.-]*$/.exec(text)?.[0] ?? '';
}

/** Words that begin as `typed` does, whatever its case, in the list's own order. */
export function matchEnglishWords(words: readonly string[], typed: string, max: number): string[] {
	if (!typed) return [];
	const start = typed.toLowerCase();
	const found: string[] = [];
	for (const word of words) {
		if (word.toLowerCase().startsWith(start) && word !== typed) {
			found.push(word);
			if (found.length === max) break;
		}
	}
	return found;
}
