/**
 * Writing into the field the keyboard types into. `execCommand` is what keeps
 * the browser's own undo working for text that never came from a key event;
 * the fallback is for a browser that has dropped it, where undo is lost but
 * the text still arrives (and React still sees an input event).
 */
export type Field = HTMLTextAreaElement | HTMLInputElement;

function fallback(el: Field, text: string, start: number, end: number) {
	el.setRangeText(text, start, end, "end");
	el.dispatchEvent(new Event("input", { bubbles: true }));
}

export function insertText(el: Field, text: string): void {
	if (document.activeElement !== el) el.focus();
	if (document.execCommand?.("insertText", false, text)) return;
	fallback(
		el,
		text,
		el.selectionStart ?? el.value.length,
		el.selectionEnd ?? el.value.length,
	);
}

/** `away`: the field has lost the focus, and is not to take it back. */
export function deleteBackward(el: Field, away = false): void {
	if (!away && document.activeElement !== el) el.focus();
	const start = el.selectionStart ?? el.value.length;
	const end = el.selectionEnd ?? start;
	if (start === end && start === 0) return;
	if (document.activeElement === el && document.execCommand?.("delete")) return;
	if (start !== end) fallback(el, "", start, end);
	else {
		const from = [...el.value.slice(0, start)].slice(0, -1).join("").length;
		fallback(el, "", from, start);
	}
}

/** Deletes the `length` UTF-16 units before the caret. */
export function deleteBefore(el: Field, length: number): void {
	const end = el.selectionStart ?? el.value.length;
	const from = Math.max(0, end - length);
	if (from === end) return;
	if (document.activeElement === el) {
		el.setSelectionRange(from, end);
		if (document.execCommand?.("delete")) return;
	}
	fallback(el, "", from, end);
}

/** Deletes what is on both sides of the caret, as one step of the browser's undo. */
export function deleteAround(el: Field, before: number, after: number): void {
	const at = el.selectionStart ?? el.value.length;
	el.setSelectionRange(at - before, at + after);
	if (document.activeElement === el && document.execCommand?.("delete")) return;
	fallback(el, "", at - before, at + after);
}

/** A sentence is enough to tell words apart in, and a long draft is not split again at each press. */
const WORD_CONTEXT = 200;

/**
 * The word that ends `before`, with the spaces after it. A line's start is as
 * far as it goes, and at one it is the line break. Japanese has no spaces to
 * go by, so the browser's dictionary says where a word begins.
 */
export function lastWord(before: string): string {
	const line = before.slice(before.lastIndexOf("\n") + 1);
	if (!line) return before.slice(-1);
	const spaces = /\s*$/.exec(line)?.[0] ?? "";
	const text = line.slice(0, line.length - spaces.length);
	const near = text.slice(-WORD_CONTEXT);
	const word = Intl.Segmenter
		? [...new Intl.Segmenter("ja", { granularity: "word" }).segment(near)].at(-1)?.segment
		: [...near].at(-1);
	return (word ?? "") + spaces;
}

/** Move the caret by whole characters, so a surrogate pair is one step. */
export function moveCaret(el: Field, delta: -1 | 1): void {
	const at = el.selectionStart ?? el.value.length;
	let to = at;
	if (delta < 0) to = [...el.value.slice(0, at)].slice(0, -1).join("").length;
	else {
		const next = [...el.value.slice(at)][0];
		to = at + (next ? next.length : 0);
	}
	el.setSelectionRange(to, to);
}

export function beforeCaret(el: Field): string {
	return el.value.slice(0, el.selectionStart ?? el.value.length);
}

/**
 * Text written while the field is not focused, as the system's IME leaves a
 * word it was composing when the field loses focus. Focusing the field to use
 * `execCommand` would pull focus back from wherever it went.
 */
export function placeText(el: Field, text: string): void {
	if (document.activeElement === el) {
		insertText(el, text);
		return;
	}
	fallback(el, text, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length);
}
