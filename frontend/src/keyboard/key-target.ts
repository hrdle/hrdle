import type { RefObject } from "react";
import type { CursorText } from "../components/pane-term";
import { bracketedPaste } from "../utils/terminal-paste";
import { type Field, beforeCaret, deleteAround, deleteBackward, deleteBefore, insertText, lastWord, placeText } from "./field";
import { OpenPairs } from "./pairs";

/**
 * Where the keyboard's text goes. A text field holds it until it is sent; a
 * pane takes each committed piece the moment it is typed, as a terminal's own
 * IME would deliver it.
 */
export interface KeyTarget {
	/** The closing half of a pair the caret is in goes past the one there instead. */
	insert(text: string): void;
	/** Both halves of a pair, with the caret between them. */
	insertPair(text: string): void;
	/**
	 * Where the caret cannot be read back: something other than this keyboard
	 * may have moved it, so a pair it was in is plain text from now on.
	 */
	forgetPairs?(): void;
	/** In a pair with nothing in it, takes both halves. */
	deleteBackward(): void;
	/** Whether `text` is right before the caret, or a pair around it, and `remove` would take it and nothing else. */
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
	const pairs = new OpenPairs();
	/** The field, with the pairs forgotten once its text or its caret is not as this keyboard left it. */
	const current = () => {
		const el = ref.current;
		const { top } = pairs;
		if (!el || !top) return el;
		const at = el.selectionStart ?? 0;
		const here =
			at === el.selectionEnd &&
			beforeCaret(el).endsWith(top.open + top.inside) &&
			el.value.startsWith(top.close, at);
		if (!here) pairs.clear();
		return el;
	};
	const write = (el: Field, text: string) => (away ? placeText : insertText)(el, text);
	const removePair = (el: Field) => {
		deleteAround(el, 1, 1);
		pairs.taken();
	};
	return {
		kind: "field",
		insert: (text) => {
			const el = current();
			if (!el) return;
			if (pairs.closes(text)) {
				const past = (el.selectionStart ?? 0) + text.length;
				el.setSelectionRange(past, past);
				pairs.stepOut();
				return;
			}
			write(el, text);
			pairs.typed(text);
		},
		insertPair: (text) => {
			const el = current();
			if (!el) return;
			write(el, text);
			// A field that is full took less of it.
			if (!beforeCaret(el).endsWith(text)) return;
			const between = (el.selectionStart ?? 0) - 1;
			el.setSelectionRange(between, between);
			pairs.open(text);
		},
		deleteBackward: () => {
			const el = current();
			if (!el) return;
			if (pairs.empty()) {
				removePair(el);
				return;
			}
			const before = beforeCaret(el).length;
			deleteBackward(el, away);
			pairs.deleted(before - beforeCaret(el).length);
		},
		canRemove: (text) => {
			const el = current();
			return !!el && (pairs.empty(text) || beforeCaret(el).endsWith(text));
		},
		remove: (text) => {
			const el = current();
			if (!el) return;
			if (pairs.empty(text)) {
				removePair(el);
				return;
			}
			deleteBefore(el, text.length);
			pairs.deleted(text.length);
		},
		deleteWord: () => {
			const el = current();
			if (!el) return;
			// What is selected goes first, as with any delete.
			if (el.selectionStart !== el.selectionEnd) deleteBackward(el, away);
			else if (pairs.empty()) removePair(el);
			else {
				const { length } = pairs.wordInside() ?? lastWord(beforeCaret(el));
				deleteBefore(el, length);
				pairs.deleted(length);
			}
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
/** As the keyboard's own arrows key sends them (`PaneKeyboard`). */
export const LEFT = "\x1b[D";
export const RIGHT = "\x1b[C";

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
 *
 * `cursorText` is the pane's screen, asked before anything past the caret is
 * touched: an agent may have drawn a question there since, or somebody typed
 * from elsewhere, and no key on this side says so.
 */
export function paneTarget(send: (data: string) => void, cursorText: () => CursorText | null = () => null): PaneTarget {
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
	const pairs = new OpenPairs();
	const lineBroken = (atStart = false) => {
		held = "";
		pairs.clear();
		edits++;
		if (line === "" && midLine === !atStart) return;
		line = "";
		midLine = !atStart;
		changed();
	};
	const deleteText = (text: string) => {
		for (const _ of text) send(DEL);
		line = line.slice(0, Math.max(0, line.length - text.length));
		pairs.deleted(text.length);
		changed();
	};
	/** Whether the caret is between the halves on the screen too, with nothing in them. */
	const inEmptyPair = (text?: string) => {
		const { top } = pairs;
		if (!top || !pairs.empty(text)) return false;
		const at = cursorText();
		return !!at && at.before.endsWith(top.open) && at.after.startsWith(top.close);
	};
	/** What was typed inside may not be drawn yet, so the opening half need only be somewhere before the cursor. */
	const closesOnScreen = (text: string) => {
		const { top } = pairs;
		if (!top || !pairs.closes(text)) return false;
		const at = cursorText();
		return !!at && at.before.includes(top.open) && at.after.startsWith(text);
	};
	/** Past the closing half and back over both, the way they were written. */
	const removePair = () => {
		send(RIGHT);
		send(DEL);
		send(DEL);
		line = line.slice(0, -1);
		pairs.taken();
		changed();
	};
	return {
		insert: (text) => {
			if (closesOnScreen(text)) {
				send(RIGHT);
				line = (line + text).slice(-LINE_KEPT);
				pairs.stepOut();
				changed();
				return;
			}
			// A newline typed into a prompt is a newline in it, not the Enter that sends it.
			send(text.includes("\n") ? bracketedPaste(text) : text);
			line = (line + text).slice(-LINE_KEPT);
			pairs.typed(text);
			changed();
		},
		insertPair: (text) => {
			send(text);
			send(LEFT);
			line = (line + text[0]).slice(-LINE_KEPT);
			pairs.open(text);
			changed();
		},
		deleteBackward: () => {
			if (inEmptyPair()) {
				removePair();
				return;
			}
			send(DEL);
			const last = [...line].at(-1) ?? "";
			line = line.slice(0, line.length - last.length);
			pairs.deleted(last.length);
			changed();
		},
		// A character of several code points (an emoji's family, a flag) is one
		// delete to some programs and several to others, and one too many eats the text before it.
		canRemove: (text) => inEmptyPair(text) || (line.endsWith(text) && eachIsOneCodePoint(text)),
		remove: (text) => {
			if (inEmptyPair(text)) removePair();
			else deleteText(text);
		},
		deleteWord: () => {
			if (inEmptyPair()) {
				removePair();
				return;
			}
			// The program's idea of a word may take the opening half with it.
			const inside = pairs.wordInside();
			if (inside && eachIsOneCodePoint(inside)) {
				deleteText(inside);
				return;
			}
			send(DELETE_WORD);
			// How much a word is, is the program's to say.
			if (line !== "") lineBroken();
			else edits++;
		},
		forgetPairs: () => pairs.clear(),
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
