import { describe, expect, it } from "bun:test";
import type { ExtendedSessionResponse } from "../../../shared/types";
import { apiToOpenSession, refreshOpenSession, sessionDir, withSession } from "./open-session";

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

describe("withSession", () => {
	const app = apiToOpenSession(listed());

	it("adds a session after the ones already open", () => {
		const other = apiToOpenSession(listed({ id: "session:2" }));
		expect(withSession([app], other)).toEqual([app, other]);
	});

	it("is the same list when the session is open, which keeps what it has", () => {
		const open = [app];
		expect(withSession(open, apiToOpenSession(listed({ name: "renamed" })))).toBe(open);
		expect(withSession(open, { ...app, peerId: "local" })).toBe(open);
	});

	it("takes the same id on another peer as another session", () => {
		const remote = { ...app, peerId: "p_1" };
		expect(withSession([app], remote)).toEqual([app, remote]);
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
