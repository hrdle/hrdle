import type { RefObject } from "react";
import { bracketedPaste } from "../utils/terminal-paste";
import { type Field, beforeCaret, deleteBackward, deleteBefore, insertText, lastWord, placeText } from "./field";

/**
 * Where the keyboard's text goes. A text field holds it until it is sent; a
 * pane takes each committed piece the moment it is typed, as a terminal's own
 * IME would deliver it.
 */
export interface KeyTarget {
	insert(text: string): void;
	deleteBackward(): void;
	/** Whether `text` is right before the caret and `remove` would take it and nothing else. */
	canRemove(text: string): boolean;
	remove(text: string): void;
	deleteWord(): void;
	/**
	 * Stands for the text and the caret as they are: equal later only if a text
	 * just inserted is still right before the caret.
	 */
	mark(): string;
	/** Runs `write` without taking the focus back, for a target whose field has lost it. */
	away?(write: () => void): void;
	/** The text before the caret: the conversion's context, and the `/` or `@` word. */
	beforeCaret(): string;
	isEmpty(): boolean;
	/** Calls back when the text before the caret changed other than through this target. */
	watch(onChange: () => void): () => void;
	/**
	 * A word still being composed when the keyboard goes: a field keeps it, as
	 * the system's IME leaves it when the field loses focus; a pane, where it
	 * cannot be written without being typed, holds it for when the keyboard is
	 * back.
	 */
	keep(reading: string): void;
	/** The word held by `keep`, once. */
	takeHeld?(): string;
	/** A field holds text to paste into; a pane is pasted into wherever its caret is. */
	readonly kind: "field" | "pane";
	/** The element whose losing focus ends the word being composed, when there is one. */
	blurTarget?(): HTMLElement | null;
}

export function fieldTarget(ref: RefObject<Field | null>): KeyTarget {
	let away = false;
	return {
		kind: "field",
		insert: (text) => {
			if (ref.current) (away ? placeText : insertText)(ref.current, text);
		},
		deleteBackward: () => {
			if (ref.current) deleteBackward(ref.current, away);
		},
		canRemove: (text) => !!ref.current && beforeCaret(ref.current).endsWith(text),
		remove: (text) => {
			if (ref.current) deleteBefore(ref.current, text.length);
		},
		deleteWord: () => {
			const el = ref.current;
			if (!el) return;
			// What is selected goes first, as with any delete.
			if (el.selectionStart !== el.selectionEnd) deleteBackward(el, away);
			else deleteBefore(el, lastWord(beforeCaret(el)).length);
		},
		mark: () => {
			const el = ref.current;
			return el ? JSON.stringify([el.selectionStart, el.selectionEnd, el.value]) : "";
		},
		away: (write) => {
			away = true;
			try {
				write();
			} finally {
				away = false;
			}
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
/** What a shell and an agent's prompt both take for "delete the word before". */
const DELETE_WORD = "\x17";

function eachIsOneCodePoint(text: string): boolean {
	if (!Intl.Segmenter) return false;
	const characters = new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(text);
	return [...characters].length === [...text].length;
}

/** The most of a line kept as the conversion's context: a sentence is plenty. */
const LINE_KEPT = 200;

export interface PaneTarget extends KeyTarget {
	/**
	 * Something other than text went to the pane. After Enter or ^C a new line
	 * starts (`atStart`); after an arrow, Tab or Esc where the caret is is unknown.
	 */
	lineBroken(atStart?: boolean): void;
}

/**
 * What lies before the caret when it is unknown: not a line's start, so a `/`
 * or `@` typed there is taken as text rather than as the start of a command.
 */
const MID_LINE = " ";

/**
 * A pane, typed into directly. Nothing on this side holds the pane's line,
 * so the text before the caret is what this keyboard has sent since the line
 * was last broken: enough for a conversion's context and for a `/` typed at
 * its start. After anything that moves the caret it is unknown, and taken to
 * be somewhere in the middle of a line.
 */
export function paneTarget(send: (data: string) => void): PaneTarget {
	// What this keyboard sent since the line was broken, and whether that
	// break left the caret at a line's start. Deleting what was sent does not
	// take the caret back past where it was.
	let line = "";
	let midLine = false;
	let held = "";
	/** Everything done to the line, counted: the pane's own text is not known here. */
	let edits = 0;
	const listeners = new Set<() => void>();
	const changed = () => {
		edits++;
		for (const l of listeners) l();
	};
	const lineBroken = (atStart = false) => {
		held = "";
		edits++;
		if (line === "" && midLine === !atStart) return;
		line = "";
		midLine = !atStart;
		changed();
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
		// A character of several code points (an emoji's family, a flag) is one
		// delete to some programs and several to others, and one too many eats the text before it.
		canRemove: (text) => line.endsWith(text) && eachIsOneCodePoint(text),
		remove: (text) => {
			for (const _ of text) send(DEL);
			line = line.slice(0, Math.max(0, line.length - text.length));
			changed();
		},
		deleteWord: () => {
			send(DELETE_WORD);
			// How much a word is, is the program's to say.
			if (line !== "") lineBroken();
			else edits++;
		},
		mark: () => String(edits),
		kind: "pane",
		beforeCaret: () => (midLine ? MID_LINE : "") + line,
		isEmpty: () => line === "" && !midLine,
		watch: (onChange) => {
			listeners.add(onChange);
			return () => listeners.delete(onChange);
		},
		// Sending it would type a word nobody committed into whatever the pane
		// is at, the moment the keyboard is put away to scroll or to read.
		keep: (reading) => {
			held = reading;
		},
		takeHeld: () => {
			const reading = held;
			held = "";
			return reading;
		},
		lineBroken,
	};
}
