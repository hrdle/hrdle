import type { RefObject } from "react";
import { bracketedPaste } from "../utils/terminal-paste";
import { type Field, beforeCaret, deleteBackward, insertText, placeText } from "./field";

/**
 * Where the keyboard's text goes. A text field holds it until it is sent; a
 * pane takes each committed piece the moment it is typed, as a terminal's own
 * IME would deliver it.
 */
export interface KeyTarget {
	insert(text: string): void;
	deleteBackward(): void;
	/** The text before the caret: the conversion's context, and the `/` or `@` word. */
	beforeCaret(): string;
	isEmpty(): boolean;
	/** Calls back when the text before the caret changed other than through this target. */
	watch(onChange: () => void): () => void;
	/**
	 * A word still being composed when the keyboard goes: a field keeps it, as
	 * the system's IME leaves it when the field loses focus.
	 */
	keep(reading: string): void;
	/** The element whose losing focus ends the word being composed, when there is one. */
	blurTarget?(): HTMLElement | null;
}

export function fieldTarget(ref: RefObject<Field | null>): KeyTarget {
	return {
		insert: (text) => {
			if (ref.current) insertText(ref.current, text);
		},
		deleteBackward: () => {
			if (ref.current) deleteBackward(ref.current);
		},
		beforeCaret: () => (ref.current ? beforeCaret(ref.current) : ""),
		isEmpty: () => (ref.current?.value ?? "") === "",
		watch: (onChange) => {
			const el = ref.current;
			if (!el) return () => {};
			el.addEventListener("input", onChange);
			// The caret moved by a tap or an arrow key changes the word too.
			document.addEventListener("selectionchange", onChange);
			return () => {
				el.removeEventListener("input", onChange);
				document.removeEventListener("selectionchange", onChange);
			};
		},
		keep: (reading) => {
			if (ref.current) placeText(ref.current, reading);
		},
		blurTarget: () => ref.current,
	};
}

const DEL = "\x7f";

/** The most of a line kept as the conversion's context: a sentence is plenty. */
const LINE_KEPT = 200;

export interface PaneTarget extends KeyTarget {
	/** Something other than text went to the pane (Enter, an arrow, a control key): the line is unknown again. */
	lineBroken(): void;
}

/**
 * A pane, typed into directly. Nothing on this side holds the pane's line,
 * so the text before the caret is what this keyboard has sent since the line
 * was last broken: enough for a conversion's context and for a `/` typed at
 * its start, and empty rather than wrong after anything that moves the caret.
 */
export function paneTarget(send: (data: string) => void): PaneTarget {
	let line = "";
	const listeners = new Set<() => void>();
	const changed = () => {
		for (const l of listeners) l();
	};
	return {
		insert: (text) => {
			// A newline typed into a prompt is a newline in it, not the Enter that sends it.
			send(text.includes("\n") ? bracketedPaste(text) : text);
			line = (line + text).slice(-LINE_KEPT);
			changed();
		},
		deleteBackward: () => {
			send(DEL);
			line = [...line].slice(0, -1).join("");
			changed();
		},
		beforeCaret: () => line,
		isEmpty: () => line === "",
		watch: (onChange) => {
			listeners.add(onChange);
			return () => listeners.delete(onChange);
		},
		// The pane gets it, as a field would keep it.
		keep(reading) {
			this.insert(reading);
		},
		lineBroken: () => {
			if (line === "") return;
			line = "";
			changed();
		},
	};
}
