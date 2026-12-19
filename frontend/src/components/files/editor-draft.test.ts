import { describe, expect, it } from "bun:test";
import type { FileContent } from "../../../../shared/types";
import {
	draftFor,
	draftFromFile,
	isDirty,
	withDisk,
	withDiskTaken,
	withSaved,
} from "./editor-draft";

function file(path: string, content: string, hash = "h0"): FileContent {
	return {
		path,
		content,
		encoding: "utf-8",
		mimeType: "text/plain",
		size: content.length,
		truncated: false,
		hash,
	};
}

describe("draftFor", () => {
	it("keeps the held draft for the same path, unsaved text and all", () => {
		const held = { ...draftFromFile(file("/a.txt", "one")), content: "one two" };
		// The viewer re-reads the file (a new object) while the editor is
		// remounted across the breakpoint: the edit must survive both.
		expect(draftFor(held, file("/a.txt", "one"), true)).toBe(held);
		expect(isDirty(draftFor(held, file("/a.txt", "one"), true))).toBe(true);
	});

	it("starts over for another path", () => {
		const held = { ...draftFromFile(file("/a.txt", "one")), content: "x" };
		const next = draftFor(held, file("/b.txt", "bee", "hb"), true);
		expect(next).toEqual({
			path: "/b.txt",
			original: "bee",
			baseHash: "hb",
			content: "bee",
			disk: null,
		});
	});

	it("holds nothing when not editing or with no file", () => {
		const held = draftFromFile(file("/a.txt", "one"));
		expect(draftFor(held, file("/a.txt", "one"), false)).toBeNull();
		expect(draftFor(held, null, true)).toBeNull();
	});
});

describe("withDisk", () => {
	it("is a conflict only when the disk hash differs from the base", () => {
		const d = draftFromFile(file("/a.txt", "one", "h0"));
		expect(withDisk(d, { hash: "h0", content: "one" })).toBe(d);
		expect(withDisk(d, { hash: "h1", content: "changed" }).disk).toEqual({
			hash: "h1",
			content: "changed",
		});
	});

	it("clears a conflict once the disk is back at the base", () => {
		const d = { ...draftFromFile(file("/a.txt", "one", "h0")), disk: { hash: "h1", content: "x" } };
		expect(withDisk(d, { hash: "h0", content: "one" }).disk).toBeNull();
	});
});

describe("withSaved", () => {
	it("keeps what was typed while the save was in flight", () => {
		const d = { ...draftFromFile(file("/a.txt", "one")), content: "one two three" };
		const saved = withSaved(d, "one two", "h2");
		expect(saved.original).toBe("one two");
		expect(saved.baseHash).toBe("h2");
		expect(saved.content).toBe("one two three");
		expect(isDirty(saved)).toBe(true);
	});
});

describe("withDiskTaken", () => {
	it("replaces the edit with the disk version", () => {
		const d = {
			...draftFromFile(file("/a.txt", "one", "h0")),
			content: "mine",
			disk: { hash: "h1", content: "theirs" },
		};
		const taken = withDiskTaken(d);
		expect(taken).toEqual({
			path: "/a.txt",
			original: "theirs",
			baseHash: "h1",
			content: "theirs",
			disk: null,
		});
		expect(isDirty(taken)).toBe(false);
	});
});
