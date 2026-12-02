import { describe, expect, it } from "bun:test";
import { herdrPaneId } from "../herdr-ids";

describe("herdrPaneId", () => {
	it("puts the workspace back in front of a tmux-style pane id", () => {
		expect(herdrPaneId("w2H", "%6")).toBe("w2H:p6");
		expect(herdrPaneId("w7T", "%4B")).toBe("w7T:p4B");
	});

	it("passes through an id that is already herdr's", () => {
		expect(herdrPaneId("w2H", "w2H:p6")).toBe("w2H:p6");
	});
});
