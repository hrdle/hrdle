import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dir, "index.css"), "utf8");

function colorBridges(block: string): string[] {
	return block
		.split("\n")
		.map((l) => l.trim())
		// Any colour that reads another variable resolves where it is declared.
		.filter((l) => /^--color-[a-z0-9-]+:.*var\(/.test(l));
}

describe("a palette below <html>", () => {
	it("declares again every colour bridge @theme declares", () => {
		const theme = css.match(/^@theme \{([\s\S]*?)^\}/m)?.[1] ?? "";
		const nested = css.match(/^\[data-palette\]:not\(:root\) \{([\s\S]*?)^\}/m)?.[1] ?? "";
		expect(colorBridges(theme).length).toBeGreaterThan(0);
		expect(colorBridges(nested)).toEqual(colorBridges(theme));
	});
});
