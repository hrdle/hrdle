import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

/**
 * Words written straight into a component's JSX never reach the term table or
 * the other language, so a name changed in ja.json stays the old name there.
 * Biome has no rule for it, so this counts them per file: a text node, a
 * `{"literal"}` child, and a `title` / `aria-label` / `placeholder` / `alt`
 * written as a plain string. The count may go down, never up; lower the
 * baseline when it does.
 *
 * A heuristic, not a parser: it misses a literal chosen by a ternary, and a
 * brand name (Hrdle, Git) counts like any other word. The baseline holds those.
 */

const SRC = join(import.meta.dir, "..");

const LETTERS = "[A-Za-z\\u3040-\\u30ff\\u4e00-\\u9fff]{2}";
const TEXT = new RegExp(`>\\s*([^<>{}\\n]*${LETTERS}[^<>{}\\n]*?)\\s*</`, "g");
const CHILD_LITERAL = new RegExp(`\\{\\s*"([^"{}\\n]*${LETTERS}[^"{}\\n]*)"\\s*\\}`, "g");
const ATTR = new RegExp(`\\b(?:title|aria-label|placeholder|alt)="([^"{}\\n]*${LETTERS}[^"{}\\n]*)"`, "g");
/** A line that is nothing but words, under a line that opened a tag. */
const TEXT_LINE = new RegExp(`^[^<>{}=;()\`"']*${LETTERS}[^<>{}=;()\`"']*$`);
const CODE_LINE = /^(\/\/|\*|\/\*|import|export|return|const|let|if|case|type|interface)\b|^(\/\/|\*|\/\*)/;

export function untranslated(source: string): string[] {
	const lines = source.split("\n");
	const found: string[] = [];
	let previous = "";
	lines.forEach((line, i) => {
		const trimmed = line.trim();
		if (CODE_LINE.test(trimmed)) {
			if (trimmed) previous = trimmed;
			return;
		}
		for (const pattern of [TEXT, CHILD_LITERAL, ATTR]) {
			for (const m of line.matchAll(pattern)) found.push(`${i + 1}: ${m[1].trim()}`);
		}
		if (previous.endsWith(">") && !previous.endsWith("=>") && TEXT_LINE.test(trimmed)) {
			found.push(`${i + 1}: ${trimmed}`);
		}
		if (trimmed) previous = trimmed;
	});
	return found;
}

const BASELINE: Record<string, number> = {
	"components/ConversationViewer.tsx": 12,
	"components/FloatingKeyboard.tsx": 2,
	"components/ImageLightbox.tsx": 1,
	"components/InputBar.tsx": 3,
	"components/Keyboard.tsx": 2,
	"components/LoginForm.tsx": 1,
	"components/PeerManager.tsx": 1,
	"components/SelectionOverlay.tsx": 3,
	"components/Terminal.tsx": 1,
	"components/WorkspaceList.tsx": 1,
	"components/chat/HtmlCard.tsx": 1,
	"components/dashboard/PeerServerCard.tsx": 2,
	"components/dashboard/ServerInfo.tsx": 4,
	"components/files/ChangesView.tsx": 1,
	"components/files/HtmlViewer.tsx": 1,
	"components/files/ViewerSettingsMenu.tsx": 1,
	"components/settings/AppearancePage.tsx": 1,
	"components/settings/VoicePage.tsx": 2,
	"components/workspace-list/CreateSessionModal.tsx": 1,
};

const files = [...new Glob("components/**/*.tsx").scanSync(SRC)].filter((f) => !f.includes(".test.")).sort();

describe("words outside i18n", () => {
	test("finds a text node, a literal child and a labelled attribute", () => {
		const sample = [
			"<div>",
			"\t<span>Selection Mode</span>",
			'\t<button title="Copy">{"Copied!"}</button>',
			"\t<p>",
			"\t\tCollecting data",
			"\t</p>",
			'\t<i className="text-th-text">{t("common.cancel")}</i>',
			"</div>",
		].join("\n");
		expect(untranslated(sample)).toEqual([
			"2: Selection Mode",
			"3: Copied!",
			"3: Copy",
			"5: Collecting data",
		]);
	});

	for (const file of files) {
		test(`${file} adds no words outside i18n`, () => {
			const found = untranslated(readFileSync(join(SRC, file), "utf8"));
			const allowed = BASELINE[file] ?? 0;
			if (found.length > allowed) {
				throw new Error(
					`${found.length} strings outside t() (baseline ${allowed}); put new text in ja.json and en.json:\n${found.join("\n")}`,
				);
			}
		});
	}
});
