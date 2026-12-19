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

export function deleteBackward(el: Field): void {
	if (document.activeElement !== el) el.focus();
	const start = el.selectionStart ?? el.value.length;
	const end = el.selectionEnd ?? start;
	if (start === end && start === 0) return;
	if (document.execCommand?.("delete")) return;
	if (start !== end) fallback(el, "", start, end);
	else {
		const from = [...el.value.slice(0, start)].slice(0, -1).join("").length;
		fallback(el, "", from, start);
	}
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
