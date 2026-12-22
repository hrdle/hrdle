import { describe, expect, test } from "bun:test";
import { acceptsFieldKeyboard, enterAction, type FieldFacts } from "./field-choice";

const text: FieldFacts = {
	tag: "input",
	type: "text",
	readOnly: false,
	disabled: false,
	terminal: false,
	autocomplete: "",
	optedOut: false,
};

describe("acceptsFieldKeyboard", () => {
	test("text fields and text areas take it", () => {
		for (const type of ["text", "search", "url", "tel"]) expect(acceptsFieldKeyboard({ ...text, type })).toBe(true);
		expect(acceptsFieldKeyboard({ ...text, tag: "textarea", type: "textarea" })).toBe(true);
	});

	test("a password stays with the system's keyboard, so its password manager can fill it", () => {
		expect(acceptsFieldKeyboard({ ...text, type: "password" })).toBe(false);
		expect(acceptsFieldKeyboard({ ...text, autocomplete: "current-password" })).toBe(false);
		expect(acceptsFieldKeyboard({ ...text, autocomplete: "one-time-code" })).toBe(false);
	});

	test("an input with no caret to read does not take it", () => {
		for (const type of ["number", "email", "checkbox", "date"]) expect(acceptsFieldKeyboard({ ...text, type })).toBe(false);
	});

	test("a field that cannot be typed into, or has a keyboard of its own, does not", () => {
		expect(acceptsFieldKeyboard({ ...text, readOnly: true })).toBe(false);
		expect(acceptsFieldKeyboard({ ...text, disabled: true })).toBe(false);
		expect(acceptsFieldKeyboard({ ...text, tag: "textarea", terminal: true })).toBe(false);
		expect(acceptsFieldKeyboard({ ...text, optedOut: true })).toBe(false);
		expect(acceptsFieldKeyboard({ ...text, tag: "other" })).toBe(false);
	});
});

describe("enterAction", () => {
	test("the field's own Enter comes first", () => {
		expect(enterAction("input", true)).toBe("none");
		expect(enterAction("textarea", true)).toBe("none");
	});

	test("otherwise a text field submits its form and a text area takes a new line", () => {
		expect(enterAction("input", false)).toBe("submit");
		expect(enterAction("textarea", false)).toBe("newline");
	});
});
