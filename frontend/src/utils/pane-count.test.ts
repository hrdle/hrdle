import { describe, expect, it } from "bun:test";
import { LOCAL_PEER_ID } from "../../../shared/types";
import { countLocalPanes } from "./pane-count";

const block = { id: "b" } as never;

describe("countLocalPanes", () => {
	it("counts every window's panes, not only the active one's", () => {
		expect(
			countLocalPanes([
				{
					state: "working",
					blocks: [block],
					windows: [
						{ id: "w1", label: "1", blockCount: 1, active: true },
						{ id: "w2", label: "2", blockCount: 3, active: false },
					],
				},
			] as never),
		).toBe(4);
	});

	it("leaves out a peer's sessions and lost ones", () => {
		expect(
			countLocalPanes([
				{ state: "working", blocks: [block, block] },
				{ state: "working", peerId: LOCAL_PEER_ID, blocks: [block] },
				{ state: "working", peerId: "mac", blocks: [block] },
				{ state: "lost", blocks: [block] },
			] as never),
		).toBe(3);
	});
});
