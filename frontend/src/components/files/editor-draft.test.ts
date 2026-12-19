import { describe, expect, it } from "bun:test";
import type { FileContent } from "../../../../shared/types";
import {
	DraftStore,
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

	it("starts over for another path, as a new session", () => {
		const held = { ...draftFromFile(file("/a.txt", "one")), content: "x" };
		const next = draftFor(held, file("/b.txt", "bee", "hb"), true);
		expect(next).toMatchObject({
			path: "/b.txt",
			original: "bee",
			baseHash: "hb",
			content: "bee",
			disk: null,
			saving: false,
		});
		expect(next?.session).not.toBe(held.session);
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
		expect(withDisk(d, { hash: "h0", content: "one" }, "h0")).toBe(d);
		expect(withDisk(d, { hash: "h1", content: "changed" }, "h0").disk).toEqual({
			hash: "h1",
			content: "changed",
		});
	});

	it("clears a conflict once the disk is back at the base", () => {
		const d = { ...draftFromFile(file("/a.txt", "one", "h0")), disk: { hash: "h1", content: "x" } };
		expect(withDisk(d, { hash: "h0", content: "one" }, "h0").disk).toBeNull();
	});

	it("drops a poll that a save overtook", () => {
		// The poll left with base h0 and read the disk before the save; the
		// save landed first and moved the base to h1.
		const saved = withSaved(
			{ ...draftFromFile(file("/a.txt", "one", "h0")), content: "one two" },
			"one two",
			"h1",
		);
		expect(withDisk(saved, { hash: "h0", content: "one" }, "h0")).toBe(saved);
		expect(saved.disk).toBeNull();
	});
});

describe("withSaved", () => {
	it("keeps what was typed while the save was in flight", () => {
		const d = { ...draftFromFile(file("/a.txt", "one")), content: "one two three", saving: true };
		const saved = withSaved(d, "one two", "h2");
		expect(saved.original).toBe("one two");
		expect(saved.baseHash).toBe("h2");
		expect(saved.content).toBe("one two three");
		expect(saved.saving).toBe(false);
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
		expect(taken).toMatchObject({
			path: "/a.txt",
			original: "theirs",
			baseHash: "h1",
			content: "theirs",
			disk: null,
		});
		expect(isDirty(taken)).toBe(false);
	});
});

describe("DraftStore", () => {
	it("follows the file being edited without telling subscribers", () => {
		const store = new DraftStore();
		let told = 0;
		store.subscribe(() => told++);
		const first = store.follow(file("/a.txt", "one"), true);
		expect(store.follow(file("/a.txt", "one"), true)).toBe(first);
		expect(store.follow(file("/a.txt", "one"), false)).toBeNull();
		expect(told).toBe(0);
	});

	it("applies an update to its own session and tells subscribers", () => {
		const store = new DraftStore();
		let told = 0;
		store.subscribe(() => told++);
		const d = store.follow(file("/a.txt", "one"), true);
		if (!d) throw new Error("no draft");
		store.update(d.session, (x) => ({ ...x, content: "one two" }));
		expect(store.get()?.content).toBe("one two");
		expect(told).toBe(1);
	});

	it("ignores an update from an earlier opening of the same file", () => {
		// A save started, the editor was closed and the file opened again: the
		// save landing must not mark the new opening's text as saved.
		const store = new DraftStore();
		const earlier = store.follow(file("/a.txt", "one"), true);
		if (!earlier) throw new Error("no draft");
		store.follow(null, false);
		const now = store.follow(file("/a.txt", "one"), true);
		store.update(earlier.session, (x) => withSaved(x, "stale", "h9"));
		expect(store.get()).toBe(now);
	});
});
