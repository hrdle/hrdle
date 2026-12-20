import { describe, expect, test } from "bun:test";
import { workspaceGroupKey, workspaceGroups } from "./workspace-groups";

describe("workspaceGroups", () => {
	test("groups each workspace as the board does", () => {
		const groups = workspaceGroups([
			{ id: "session:a", state: "idle", indicatorState: "waiting_input" },
			{ id: "session:b", state: "idle", indicatorState: "processing" },
			{ id: "session:c", state: "idle", indicatorState: "completed", unseen: true },
			{ id: "session:d", state: "idle", indicatorState: "completed" },
		]);
		expect(groups.get(workspaceGroupKey("session:a"))).toBe("needsYou");
		expect(groups.get(workspaceGroupKey("session:b"))).toBe("working");
		expect(groups.get(workspaceGroupKey("session:c"))).toBe("unseen");
		expect(groups.get(workspaceGroupKey("session:d"))).toBe("idle");
	});

	test("a peer's workspace is not this server's one of the same id", () => {
		const groups = workspaceGroups([
			{ id: "session:a", state: "idle", indicatorState: "processing" },
			{ id: "session:a", state: "idle", peerId: "p_1", indicatorState: "waiting_input" },
		]);
		expect(groups.get(workspaceGroupKey("session:a"))).toBe("working");
		expect(groups.get(workspaceGroupKey("session:a", "p_1"))).toBe("needsYou");
	});

	test("the local peer's id and no id are the same server", () => {
		expect(workspaceGroupKey("session:a", "local")).toBe(workspaceGroupKey("session:a"));
	});

	test("a closed workspace has no group, as the board leaves it out", () => {
		const groups = workspaceGroups([{ id: "session:a", state: "lost", indicatorState: "completed" }]);
		expect(groups.get(workspaceGroupKey("session:a"))).toBeUndefined();
	});

	test("a workspace not in the list has no group", () => {
		expect(workspaceGroups([]).get(workspaceGroupKey("session:a"))).toBeUndefined();
	});
});
