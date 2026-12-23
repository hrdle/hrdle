import { lastWord } from "./field";

/** The brackets offered for かっこ, each picked as a pair with the caret put between them. */
export const PAIRS = ["「」", "（）", "()", "『』", "【】", "[]", "{}"] as const;

export function isPair(text: string): boolean {
	return (PAIRS as readonly string[]).includes(text);
}

/** A pair the caret is in, and what was typed into it so far. */
export interface OpenPair {
	open: string;
	close: string;
	inside: string;
}

const count = (text: string, c: string) => text.split(c).length - 1;

/**
 * The pairs this keyboard opened and the caret is still in, innermost last.
 * It is what lets a delete take both halves, and a bracket typed at the closing
 * one go past it: without having opened the pair itself, neither may touch what
 * follows the caret.
 */
export class OpenPairs {
	private stack: OpenPair[] = [];

	get top(): OpenPair | undefined {
		return this.stack.at(-1);
	}

	/** The closing halves after the caret, nearest first. */
	get closers(): string {
		return this.stack.map((p) => p.close).reverse().join("");
	}

	open(text: string): void {
		const [open, close] = text;
		this.stack.push({ open, close, inside: "" });
	}

	typed(text: string): void {
		if (this.top) this.top.inside += text;
	}

	/** Units deleted before the caret. */
	deleted(length: number): void {
		const { top } = this;
		if (!top) return;
		if (length > top.inside.length) this.clear();
		else top.inside = top.inside.slice(0, top.inside.length - length);
	}

	/** Whether `text` is the closing half that is there already, rather than one of a bracket typed inside. */
	closes(text: string): boolean {
		const { top } = this;
		return !!top && text === top.close && count(top.inside, top.open) === count(top.inside, top.close);
	}

	/** The caret went past the closing half. */
	stepOut(): void {
		const done = this.stack.pop();
		if (done) this.typed(done.open + done.inside + done.close);
	}

	/** Whether the caret is between the halves of `text`, or of any pair, with nothing typed. */
	empty(text?: string): boolean {
		const { top } = this;
		return !!top && top.inside === "" && (text === undefined || text === top.open + top.close);
	}

	/** Both halves of the empty pair were deleted. */
	taken(): void {
		this.stack.pop();
	}

	/** What a deleted word may take: no more than was typed inside, or the opening half would go alone. */
	wordInside(): string | null {
		return this.top?.inside ? lastWord(this.top.inside) : null;
	}

	clear(): void {
		this.stack = [];
	}
}
