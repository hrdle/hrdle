import { describe, expect, it } from "bun:test";
import type { ExtendedSessionResponse } from "../../../shared/types";
import { apiToOpenSession, refreshOpenSession, sessionDir } from "./open-session";

const listed = (over: Partial<ExtendedSessionResponse> = {}) =>
	({
		id: "session:1",
		name: "app",
		state: "idle",
		currentPath: "/home/u/app",
		...over,
	}) as ExtendedSessionResponse;

describe("refreshOpenSession", () => {
	it("replaces the directory the session was opened with", () => {
		const open = apiToOpenSession(listed({ currentPath: "" }));
		expect(refreshOpenSession(open, listed()).currentPath).toBe("/home/u/app");
	});

	it("keeps the last known directory through a list that has none", () => {
		const open = apiToOpenSession(listed());
		expect(refreshOpenSession(open, listed({ currentPath: undefined })).currentPath).toBe("/home/u/app");
	});

	it("follows a rename and keeps the peer", () => {
		const open = { ...apiToOpenSession(listed()), peerId: "p_1" };
		expect(refreshOpenSession(open, listed({ name: "renamed" }))).toMatchObject({
			name: "renamed",
			peerId: "p_1",
		});
	});

	it("is the same object when nothing changed", () => {
		const open = apiToOpenSession(listed());
		expect(refreshOpenSession(open, listed())).toBe(open);
	});
});

describe("sessionDir", () => {
	const block = (currentPath: string, isActive: boolean) =>
		({ blockId: currentPath, currentPath, isActive }) as never;

	it("is the session's own directory first", () => {
		expect(sessionDir({ currentPath: "/a", blocks: [block("/b", true)] })).toBe("/a");
	});

	it("falls back to the focused block, then to any block that has one", () => {
		expect(sessionDir({ currentPath: "", blocks: [block("/b", false), block("/c", true)] })).toBe("/c");
		expect(sessionDir({ currentPath: "", blocks: [block("/b", false), block("", true)] })).toBe("/b");
	});

	it("is undefined, never the root, when no directory is known", () => {
		expect(sessionDir({ currentPath: "", blocks: [block("", true)] })).toBeUndefined();
		expect(sessionDir(undefined)).toBeUndefined();
	});
});
