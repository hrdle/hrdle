import { describe, expect, test } from "bun:test";
import { snapSide } from "./dashboard-side";

describe("snapSide", () => {
	const row = { left: 0, right: 1000 };

	test("settles at the half the panel's centre is in", () => {
		expect(snapSide(499, row)).toBe("left");
		expect(snapSide(501, row)).toBe("right");
	});

	test("reads the half from the row, not the screen", () => {
		expect(snapSide(550, { left: 200, right: 1000 })).toBe("left");
	});
});
