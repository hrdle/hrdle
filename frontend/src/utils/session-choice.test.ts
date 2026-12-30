import { expect, test } from "bun:test";
import { chooseSession, isLatestChoice, openLater } from "./session-choice";

test("a later choice takes the place of an earlier one", () => {
	const first = chooseSession();
	expect(isLatestChoice(first)).toBe(true);
	const second = chooseSession();
	expect(isLatestChoice(first)).toBe(false);
	expect(isLatestChoice(second)).toBe(true);
});

test("one opened late leaves the choice made while it waited the latest", () => {
	const open = openLater();
	const meanwhile = chooseSession();
	open(() => chooseSession());
	expect(isLatestChoice(meanwhile)).toBe(true);
});

test("one opened late takes the place of a choice made before it was asked for", () => {
	const before = chooseSession();
	const open = openLater();
	open(() => chooseSession());
	expect(isLatestChoice(before)).toBe(false);
});
