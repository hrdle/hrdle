import type { WordCandidate } from "./word-candidates";

/**
 * A `/` or `@` word being typed straight into a pane. Nothing on this side
 * holds the pane's line, so the word is followed key by key from where its
 * chip started it, and a candidate is put in by editing what was typed.
 */
export interface PaneWord {
	kind: "slash" | "at";
	/** What has gone into the pane for this word, its `/` or `@` included. */
	typed: string;
	/** A shell names a file without the `@`. */
	plain: boolean;
}

const DEL = "\x7f";

/** The word a chip starts, and what goes into the pane for it. */
export function startWord(kind: PaneWord["kind"], plain = false): { word: PaneWord; send: string } {
	const sigil = kind === "slash" ? "/" : plain ? "" : "@";
	return { word: { kind, typed: sigil, plain: kind === "at" && plain }, send: sigil };
}

/** What a list of candidates is asked for. */
export function wordQuery(word: PaneWord): string {
	return word.kind === "at" && !word.plain ? word.typed.slice(1) : word.typed;
}

/**
 * The word after a key went to the pane: a character adds to it, a delete
 * takes one off, and anything else (Enter, space, an arrow, a control key)
 * ends it.
 */
export function followKey(word: PaneWord, sent: string): PaneWord | null {
	if (sent === DEL) {
		const chars = [...word.typed];
		if (chars.length === 0) return null;
		chars.pop();
		const typed = chars.join("");
		// Deleting the sigil ends the word; a shell's has none to delete.
		if (!word.plain && typed === "") return null;
		return { ...word, typed };
	}
	if ([...sent].length !== 1 || sent === " " || sent < " ") return null;
	return { ...word, typed: word.typed + sent };
}

/**
 * The keys that turn what was typed into the candidate: deletes back to where
 * the two part, then the rest. A folder keeps the word going.
 */
export function pickCandidate(
	word: PaneWord,
	candidate: WordCandidate,
): { send: string; word: PaneWord | null } {
	const full = (word.kind === "at" && !word.plain ? "@" : "") + candidate.text;
	const typed = [...word.typed];
	const target = [...full];
	let same = 0;
	while (same < typed.length && same < target.length && typed[same] === target[same]) same++;
	const send =
		DEL.repeat(typed.length - same) + target.slice(same).join("") + (candidate.open ? "" : " ");
	return { send, word: candidate.open ? { ...word, typed: full } : null };
}
