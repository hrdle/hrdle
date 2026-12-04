import { describe, expect, test } from "bun:test";
import { CARD_HEIGHT_MESSAGE, cardDocument } from "../html-card";

const palette = { scheme: "dark" as const, text: "#eee", muted: "#888", surface: "#222", border: "#333", accent: "#d97757" };

describe("cardDocument", () => {
	test("wraps the fragment with the palette and a height report", () => {
		const doc = cardDocument("<p>hi</p>", palette);
		expect(doc).toContain("<p>hi</p>");
		expect(doc).toContain("color-scheme:dark");
		expect(doc).toContain("--accent:#d97757");
		expect(doc).toContain(CARD_HEIGHT_MESSAGE);
		expect(doc).toContain('<base target="_blank">');
	});
});
