/** Input types whose caret can be read and moved, which typing into a field needs. */
const TEXT_TYPES = new Set(["text", "search", "url", "tel"]);

/** What decides whether a field takes Hrdle's keyboard, read off the element. */
export interface FieldFacts {
	tag: "input" | "textarea" | "other";
	type: string;
	readOnly: boolean;
	disabled: boolean;
	/** The terminal's own input (`xterm-helper-textarea`). */
	terminal: boolean;
	autocomplete: string;
	/** Inside `data-own-keyboard` (a field with a keyboard of its own) or `data-system-keyboard`. */
	optedOut: boolean;
}

/**
 * A text field nothing else looks after. Not a password, so the system's
 * password manager can fill it.
 */
export function acceptsFieldKeyboard(f: FieldFacts): boolean {
	if (f.tag === "other") return false;
	if (f.tag === "input" && !TEXT_TYPES.has(f.type)) return false;
	if (f.readOnly || f.disabled || f.terminal || f.optedOut) return false;
	return !/password|one-time-code/.test(f.autocomplete);
}

/**
 * Enter with nothing being composed: nothing more when the field's own Enter
 * handled it (a search run, a dialog's OK), else a form's submit for a text
 * field and a new line in a text area.
 */
export function enterAction(tag: "input" | "textarea", handled: boolean): "none" | "submit" | "newline" {
	if (handled) return "none";
	return tag === "input" ? "submit" : "newline";
}
