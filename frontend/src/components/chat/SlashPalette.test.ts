import { describe, expect, test } from "bun:test";
import { type PaletteEntry, entrySigil, filterEntries, slashQuery } from "./SlashPalette";

const entries: PaletteEntry[] = [
	{ name: "new", kind: "builtin" },
	{ name: "compact", kind: "builtin" },
	{ name: "rex", kind: "skill", sigil: "$" },
	{ name: "review-agent", kind: "skill", sigil: "$" },
];

describe("slash palette", () => {
	test("opens on a leading / or $ word and nothing else", () => {
		expect(slashQuery("/")).toEqual({ sigil: "/", word: "" });
		expect(slashQuery("/Com")).toEqual({ sigil: "/", word: "com" });
		expect(slashQuery("$re")).toEqual({ sigil: "$", word: "re" });
		expect(slashQuery("/new now")).toBeNull();
		expect(slashQuery("say $rex")).toBeNull();
		expect(slashQuery("/a/b")).toBeNull();
	});

	test("a slash offers slash entries, a $ offers skills", () => {
		expect(filterEntries(entries, { sigil: "/", word: "" }).map((e) => e.name)).toEqual([
			"new",
			"compact",
		]);
		expect(filterEntries(entries, { sigil: "$", word: "re" }).map((e) => e.name)).toEqual([
			"rex",
			"review-agent",
		]);
		expect(filterEntries(entries, { sigil: "/", word: "rex" })).toEqual([]);
	});

	test("an entry is typed with its own sigil", () => {
		expect(entrySigil({ name: "new", kind: "builtin" })).toBe("/");
		expect(entrySigil({ name: "rex", kind: "skill", sigil: "$" })).toBe("$");
	});
});
