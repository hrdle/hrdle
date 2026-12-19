import { afterEach, beforeAll, describe, expect, it } from "bun:test";

beforeAll(() => {
	if (typeof globalThis.window === "undefined") {
		(globalThis as { window?: EventTarget }).window = new EventTarget();
	}
});

describe("font size announcements", () => {
	const off: Array<() => void> = [];
	afterEach(() => {
		for (const stop of off.splice(0)) stop();
	});

	it("reaches the session's panes and no other session's", async () => {
		const { announceFontSize, onFontSizeAnnounced } = await import("./terminal-themes");
		const got: string[] = [];
		off.push(onFontSizeAnnounced("s1", (n) => got.push(`a${n}`)));
		off.push(onFontSizeAnnounced("s1", (n) => got.push(`b${n}`)));
		off.push(onFontSizeAnnounced("s2", (n) => got.push(`c${n}`)));
		announceFontSize("s1", 18);
		expect(got).toEqual(["a18", "b18"]);
	});

	it("stops reaching a pane that has gone", async () => {
		const { announceFontSize, onFontSizeAnnounced } = await import("./terminal-themes");
		const got: number[] = [];
		const stop = onFontSizeAnnounced("s1", (n) => got.push(n));
		stop();
		announceFontSize("s1", 20);
		expect(got).toEqual([]);
	});
});
