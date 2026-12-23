import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const COMPONENTS = join(import.meta.dir, "..", "..", "components");
const RAW = /\bSESSION_ACCENTS\b|\bsessionAccent\b|\bpeerColor\b|\bpeer\.color\b/g;

/**
 * Where the color itself is wanted: a swatch it is chosen from, and the form
 * that edits it. The number is how many times the file names one.
 */
const CHOOSING: Record<string, number> = {
	"PeerManager.tsx": 2,
	"workspace-list/SessionMenuDialog.tsx": 1,
};

/** The source without its imports and without what is handed to `markColor(...)`. */
function outsideMarkColor(source: string): string {
	const text = source.replace(/^import[\s\S]*?;$/gm, "");
	let out = "";
	let at = 0;
	for (;;) {
		const start = text.indexOf("markColor(", at);
		if (start === -1) return out + text.slice(at);
		out += text.slice(at, start);
		let depth = 0;
		at = start + "markColor".length;
		do {
			if (text[at] === "(") depth++;
			else if (text[at] === ")") depth--;
			at++;
		} while (depth > 0 && at < text.length);
	}
}

function rawUses(): Record<string, number> {
	const found: Record<string, number> = {};
	for (const file of readdirSync(COMPONENTS, { recursive: true }) as string[]) {
		if (!file.endsWith(".tsx") || file.includes("__tests__")) continue;
		const uses = outsideMarkColor(readFileSync(join(COMPONENTS, file), "utf8")).match(RAW);
		if (uses) found[file] = uses.length;
	}
	return found;
}

describe("a session's and a server's color", () => {
	test("is drawn through markColor, so Mono and Phosphor show no hue of their own", () => {
		expect(rawUses()).toEqual(CHOOSING);
	});

	test("the check sees a color drawn as it is", () => {
		const uses = (source: string) => outsideMarkColor(source).match(RAW)?.length ?? 0;
		expect(uses("style={{ color: session.peerColor }}")).toBe(1);
		expect(uses("markColor(sessionAccent(s.theme) ?? s.peerColor)")).toBe(0);
	});
});
