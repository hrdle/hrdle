import { describe, expect, test } from "bun:test";
import type { ConversationMessage } from "../../../shared/types";
import {
	NO_PAGES,
	receiveInitial,
	receiveOlder,
	receiveUpdate,
} from "./conversation-pages";

const m = (id: string): ConversationMessage => ({ id, role: "user", content: id });
const ids = (messages: ConversationMessage[]) => messages.map((x) => x.id);

describe("conversation pages", () => {
	test("a page read in goes above what is held, and takes its cursor", () => {
		const start = receiveInitial(NO_PAGES, [m("c"), m("d")], 200);
		const loading = { ...start, loadingOlder: true };
		const more = receiveOlder(loading, 200, [m("a"), m("b")], 100);
		expect(ids(more.messages)).toEqual(["a", "b", "c", "d"]);
		expect(more.olderCursor).toBe(100);
		expect(more.loadingOlder).toBe(false);

		const top = receiveOlder(more, 100, [m("z")], undefined);
		expect(ids(top.messages)).toEqual(["z", "a", "b", "c", "d"]);
		expect(top.olderCursor).toBeNull();
	});

	test("a page for a cursor no longer held is ignored", () => {
		const held = receiveInitial(NO_PAGES, [m("c")], 200);
		expect(receiveOlder(held, 300, [m("x")], 100)).toBe(held);
	});

	test("a reconnect that overlaps keeps the pages read in above it", () => {
		let held = receiveInitial(NO_PAGES, [m("c"), m("d")], 200);
		held = receiveOlder(held, 200, [m("a"), m("b")], 100);
		held = receiveUpdate(held, [m("e")]);
		const again = receiveInitial(held, [m("d"), m("e"), m("f")], 300);
		expect(ids(again.messages)).toEqual(["a", "b", "c", "d", "e", "f"]);
		expect(again.olderCursor).toBe(100);
	});

	test("an initial page that shares nothing with what is held replaces it", () => {
		const held = receiveInitial(NO_PAGES, [m("a"), m("b")], 100);
		const other = receiveInitial({ ...held, loadingOlder: true }, [m("x")], undefined);
		expect(ids(other.messages)).toEqual(["x"]);
		expect(other.olderCursor).toBeNull();
		expect(other.loadingOlder).toBe(false);
	});
});
