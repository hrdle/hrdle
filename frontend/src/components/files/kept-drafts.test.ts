import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { FileContent } from "../../../../shared/types";
import { DraftStore, withSaved } from "./editor-draft";
import { dropKeptDraft, dropOldDrafts, keepDraft, keptDraftKey, moveKeptDrafts, readKeptDraft, writeKeptDrafts } from "./kept-drafts";

const DAY = 24 * 60 * 60 * 1000;

function fakeStorage() {
	const methods: Record<string, unknown> & ThisType<Record<string, string>> = {
		getItem(k: string) { return this[k] ?? null; },
		setItem(k: string, v: string) { this[k] = v; },
		removeItem(k: string) { delete this[k]; },
	};
	return Object.create(methods);
}

function key(path: string, peerId?: string): string {
	const k = keptDraftKey(peerId, path);
	if (!k) throw new Error(`not kept: ${path}`);
	return k;
}

const file = (content: string, hash: string): FileContent => ({
	path: "/a.txt", content, hash, encoding: "utf-8", mimeType: "text/plain", size: content.length, truncated: false,
});

beforeEach(() => {
	Object.assign(globalThis, { localStorage: fakeStorage() });
});
afterEach(() => {
	writeKeptDrafts();
	Reflect.deleteProperty(globalThis, "localStorage");
});

describe("kept drafts", () => {
	it("tells the same path on two machines apart", () => {
		keepDraft(key("/a.txt"), { content: "here", baseHash: "h0", at: Date.now() });
		keepDraft(key("/a.txt", "p1"), { content: "there", baseHash: "h0", at: Date.now() });
		writeKeptDrafts();
		expect(readKeptDraft(key("/a.txt"))?.content).toBe("here");
		expect(readKeptDraft(key("/a.txt", "p1"))?.content).toBe("there");
	});

	it("does not keep a file that may hold a secret", () => {
		expect(keptDraftKey(undefined, "/p/.env")).toBeNull();
		expect(keptDraftKey(undefined, "/home/u/.ssh/config")).toBeNull();
	});

	it("reads one still waiting to be written, and a drop takes it too", () => {
		keepDraft(key("/a.txt"), { content: "typed", baseHash: "h0", at: Date.now() });
		expect(readKeptDraft(key("/a.txt"))?.content).toBe("typed");
		dropKeptDraft(key("/a.txt"));
		writeKeptDrafts();
		expect(Object.keys(localStorage)).toEqual([]);
	});

	it("drops what is over a week old, and nothing else", () => {
		localStorage.setItem(key("/old.txt"), JSON.stringify({ content: "x", baseHash: null, at: Date.now() - 8 * DAY }));
		localStorage.setItem(key("/new.txt"), JSON.stringify({ content: "x", baseHash: null, at: Date.now() - 6 * DAY }));
		localStorage.setItem("hrdle-theme", "night");
		expect(readKeptDraft(key("/old.txt"))).toBeNull();
		dropOldDrafts();
		expect(Object.keys(localStorage).sort()).toEqual([key("/new.txt"), "hrdle-theme"].sort());
	});

	it("makes room by dropping the oldest", () => {
		const big = "x".repeat(1_200_000);
		for (const [i, name] of ["/1", "/2", "/3"].entries()) {
			keepDraft(key(name), { content: big, baseHash: null, at: Date.now() - 1000 + i });
			writeKeptDrafts();
		}
		expect(Object.keys(localStorage).sort()).toEqual([key("/2"), key("/3")]);
	});
});

describe("what a review found", () => {
	it("follows a rename, of the file or of a folder above it, on its machine only", () => {
		for (const k of [key("/d/a.txt"), key("/dx.txt"), key("/d/a.txt", "p1")]) {
			keepDraft(k, { content: "typed", baseHash: "h0", at: Date.now() });
		}
		moveKeptDrafts(undefined, "/d", "/e");
		moveKeptDrafts(undefined, "/dx.txt", "/dy.txt");
		expect(Object.keys(localStorage).sort()).toEqual(
			[key("/e/a.txt"), key("/dy.txt"), key("/d/a.txt", "p1")].sort(),
		);
	});

	it("does not carry a draft to a name that may hold a secret", () => {
		keepDraft(key("/a.txt"), { content: "typed", baseHash: "h0", at: Date.now() });
		moveKeptDrafts(undefined, "/a.txt", "/.env");
		expect(Object.keys(localStorage)).toEqual([]);
	});

	it("keeps the largest editable file, and the earlier text when it grows past the limit", () => {
		const k = key("/a.txt");
		const lines = "\n".repeat(1_000_000);
		keepDraft(k, { content: lines, baseHash: "h0", at: Date.now() });
		writeKeptDrafts();
		keepDraft(k, { content: "x".repeat(3_000_001), baseHash: "h0", at: Date.now() });
		writeKeptDrafts();
		expect(readKeptDraft(k)?.content === lines).toBe(true);
	});
});

describe("DraftStore with a kept draft", () => {
	const edit = (store: DraftStore, content: string) => {
		const session = store.get()?.session ?? 0;
		store.update(session, (d) => ({ ...d, content }));
		return session;
	};

	it("keeps unsaved text until it is saved, typed back or discarded", () => {
		const k = key("/a.txt");
		const store = new DraftStore();
		store.follow(file("one", "h0"), true, k);
		const session = edit(store, "one two");
		expect(readKeptDraft(k)).toMatchObject({ content: "one two", baseHash: "h0" });
		store.update(session, (d) => withSaved(d, "one two", "h1"));
		expect(readKeptDraft(k)).toBeNull();

		edit(store, "again");
		edit(store, "one two");
		expect(readKeptDraft(k)).toBeNull();

		edit(store, "again");
		store.discard();
		expect(readKeptDraft(k)).toBeNull();
	});

	it("goes on from a kept draft, unsaved", () => {
		const kept = { content: "one two", baseHash: "h0", at: 1 };
		const draft = new DraftStore().follow(file("one", "h0"), true, key("/a.txt"), kept);
		expect(draft).toMatchObject({ content: "one two", original: "one", baseHash: "h0", disk: null });
	});

	it("shows a file changed since as a conflict, not to be saved over unasked", () => {
		const kept = { content: "one two", baseHash: "h0", at: 1 };
		const draft = new DraftStore().follow(file("theirs", "h9"), true, key("/a.txt"), kept);
		expect(draft).toMatchObject({ content: "one two", baseHash: "h0", disk: { hash: "h9", content: "theirs" } });
	});
});
