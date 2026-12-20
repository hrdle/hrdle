import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { DEFAULT_FONT_SIZE, loadDefaultFontSize, loadFontSize, saveFontSize, setDefaultFontSize } from "./terminal-themes";

const store = new Map<string, string>();
const original = globalThis.localStorage;
afterAll(() => {
	globalThis.localStorage = original;
});
globalThis.localStorage = {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => void store.set(k, v),
	removeItem: (k: string) => void store.delete(k),
	clear: () => store.clear(),
	key: () => null,
	length: 0,
} as Storage;

describe("the size new sessions start at", () => {
	beforeEach(() => store.clear());

	it("starts a session with no size of its own at the default", () => {
		expect(loadFontSize("session:new")).toBe(DEFAULT_FONT_SIZE);
		setDefaultFontSize(18, []);
		expect(loadDefaultFontSize()).toBe(18);
		expect(loadFontSize("session:new")).toBe(18);
	});

	it("leaves a session already open at the size it was drawn at", () => {
		saveFontSize("session:pinched", 11);
		setDefaultFontSize(18, ["session:pinched", "session:untouched"]);
		expect(loadFontSize("session:pinched")).toBe(11);
		expect(loadFontSize("session:untouched")).toBe(DEFAULT_FONT_SIZE);
		setDefaultFontSize(20, ["session:untouched"]);
		expect(loadFontSize("session:untouched")).toBe(DEFAULT_FONT_SIZE);
	});
});
