import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

/**
 * Components take their neutrals from the theme tokens.
 *
 * A neutral written straight into a class (`text-zinc-500`, `bg-white/[0.04]`,
 * `bg-[#0a0a0a]`) is one shade in both themes, which is how light mode came to
 * show a black list under a paper terminal. The tokens (`th-*`, `cv-*`) carry a
 * value per theme, and a hue that needs a deeper shade on paper names it under
 * `light:`.
 */

const SRC = join(import.meta.dir, "..", "..");

/**
 * Neutrals that mean the same thing in both themes. A photo is viewed on black
 * whatever the page around it is, a control drawn over a picture has to read
 * against the picture, a preview of an HTML page is that page on its own white,
 * a model's legend color names the model, and a switch's knob reads against
 * its own track.
 */
const FIXED: Record<string, string[]> = {
	"components/ImageLightbox.tsx": ["bg-black/90", "bg-black/50", "hover:bg-black/70", "text-white"],
	"components/chat/ChatComposer.tsx": ["border-white/70", "bg-black/70", "text-white"],
	"components/chat/SlashPalette.tsx": ["text-[#e8957a]"],
	"components/dashboard/ModelUsageChart.tsx": ["bg-slate", "bg-zinc"],
	"components/files/HtmlViewer.tsx": ["bg-white"],
	"components/files/ViewerSettingsMenu.tsx": ["after:bg-white"],
	"components/settings/MainSection.tsx": ["bg-white"],
};

const NEUTRAL =
	/(?<![\w-])(?:[a-z-]+(?:\/[a-z]+)?:)*(?:bg|text|border|ring|divide|placeholder|from|to|via)-(?:zinc|neutral|gray|slate|stone|white|black|\[#[0-9a-fA-F]{3,8}\])(?:\/(?:\[[0-9.]+\]|[0-9]+))?(?![\w-]*:)/g;
/** White text on a saturated fill is white in both themes. */
const SATURATED_BG =
	/\bbg-(?:(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[5-7]00|cv-accent)\b/;

/**
 * The lamp is a saturated fill in Night and Day, but Mono and Phosphor light it
 * nearly white, so white text on it names its shade for those two as well.
 */
const LAMP_BG = /\bbg-lamp\b/;
const TONED_TEXT = /\bmono:text-\S+.*\bphosphor:text-|\bphosphor:text-\S+.*\bmono:text-/;

const whiteOnFill = (line: string) =>
	SATURATED_BG.test(line) || (LAMP_BG.test(line) && TONED_TEXT.test(line));

const files = [...new Glob("components/**/*.tsx").scanSync(SRC)].sort();

describe("theme tokens", () => {
	test("finds the components", () => {
		expect(files.length).toBeGreaterThan(50);
	});

	test("white on the lamp passes only with its Mono and Phosphor shades", () => {
		expect(whiteOnFill("bg-lamp text-white mono:text-key-text phosphor:text-key-text")).toBe(true);
		expect(whiteOnFill("bg-lamp text-white")).toBe(false);
		expect(whiteOnFill("bg-lamp text-white mono:text-key-text")).toBe(false);
	});

	for (const file of files) {
		test(`${file} uses no hard-coded neutral`, () => {
			const offenders = readFileSync(join(SRC, file), "utf8")
				.split("\n")
				.flatMap((line, i) =>
					[...line.matchAll(NEUTRAL)]
						.map((m) => m[0])
						.filter((cls) => !(cls === "text-white" && whiteOnFill(line)))
						.filter((cls) => !FIXED[file]?.includes(cls))
						.map((cls) => `${i + 1}: ${cls}`),
				);
			expect(offenders).toEqual([]);
		});
	}
});
