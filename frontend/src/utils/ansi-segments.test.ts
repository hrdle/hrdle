import { describe, expect, test } from "bun:test";
import { ansiSegments } from "./ansi-segments";

describe("ansiSegments", () => {
	test("plain text is one segment", () => {
		expect(ansiSegments("a\n  b")).toEqual([{ text: "a\n  b" }]);
	});

	test("a truecolor foreground runs until the default color returns", () => {
		const segs = ansiSegments("\x1b[38;2;255;193;7mX Y\x1b[39m done");
		expect(segs.map((s) => s.text)).toEqual(["X Y", " done"]);
		expect(segs[0].color?.dark).toBe("rgb(255 193 7)");
		expect(segs[1].color).toBeUndefined();
	});

	test("a very light color is pulled darker for the light theme", () => {
		const [seg] = ansiSegments("\x1b[38;2;250;250;250mwhite");
		expect(seg.color?.dark).toBe("rgb(250 250 250)");
		expect(seg.color?.light).not.toBe(seg.color?.dark);
	});

	test("bold ends at 22, and a background is dropped without eating the foreground", () => {
		const segs = ansiSegments("\x1b[1mContext\x1b[22m \x1b[48;2;1;2;3;38;5;196mred");
		expect(segs[0]).toEqual({ text: "Context", bold: true });
		expect(segs[2].text).toBe("red");
		expect(segs[2].color?.dark).toBe("rgb(255 0 0)");
	});

	test("other sequences are removed", () => {
		expect(ansiSegments("a\x1b[2Kb\x1b]0;title\x07c")).toEqual([{ text: "abc" }]);
	});
});
