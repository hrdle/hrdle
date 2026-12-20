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

/**
 * A hue from Tailwind's palette (`text-blue-400`, `bg-red-600/20`) or a hex
 * written into a component is one colour in every theme, and names a meaning
 * the tokens already carry: `danger` for what cannot be taken back,
 * `th-success` and `th-warning` for a status, `key` for the lit key (the
 * primary button, a meter's fill), `lamp` and `lamp-amber` for the machine
 * and for Needs you. Each has its shade per theme, so Mono and Phosphor stay
 * grey and green and Day gets a colour dark enough to read on paper.
 */
const HUE =
	/(?<![\w-])(?:[a-z0-9-]+:)*(?:bg|text|border|ring|outline|divide|placeholder|from|to|via|fill|stroke|accent|caret|decoration|shadow)-(?:[trblxy]-)?(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}(?:\/(?:\[[0-9.]+\]|\d+))?(?![\w-])/g;
const HEX = /#[0-9a-fA-F]{3,8}\b/g;
/** `rgb()` and `hsl()` with numbers in them; a grey (r = g = b, or no saturation) is not a hue. */
const FUNCTION_COLOUR = /\b(rgba?|hsla?)\(\s*(\d+(?:\.\d+)?)(?:deg)?[\s,]+(\d+(?:\.\d+)?)%?[\s,]+(\d+(?:\.\d+)?)%?/g;
const chromatic = (m: RegExpMatchArray) =>
	m[1].startsWith("hsl") ? Number(m[3]) > 0 : !(m[2] === m[3] && m[3] === m[4]);

/**
 * Colours that are the thing itself rather than a meaning: the terminal's own
 * palette, a colour a person picks for a server or an agent, an agent's mark,
 * the fallbacks an HTML card is given before its variables resolve, the
 * checkerboard behind a transparent picture, and the white of a mask (which
 * says how much shows, not what colour).
 */
const COLOUR_IS_THE_POINT: Record<string, number> = {
	"components/terminal-themes.ts": 20,
	"components/PeerManager.tsx": 12,
	"components/workspace-list/PaneRows.tsx": 10,
	"utils/agentDisplay.ts": 40,
	"components/chat/HtmlCard.tsx": 5,
	"components/files/ImageViewer.tsx": 4,
	"components/dashboard/UsageChart.tsx": 2,
};

/**
 * Files another change is rebuilding at the same time. Each may only lose
 * colours, never gain one; the entry goes when it reaches none.
 */
const PENDING: Record<string, number> = {
	"components/InputBar.tsx": 8,
	"components/Onboarding.tsx": 5,
	"components/SessionActionBar.tsx": 14,
	"components/Terminal.tsx": 18,
	"components/files/CreateMenu.tsx": 4,
	"components/files/DiffViewer.tsx": 31,
	"components/files/FileActionsSheet.tsx": 12,
	"components/files/FileEditor.tsx": 23,
	"components/files/FileViewer.tsx": 47,
	"components/files/JumpSheet.tsx": 10,
	"components/files/PromptComposer.tsx": 3,
	"components/files/ViewerSettingsMenu.tsx": 1,
};

const comment = (line: string) => /^\s*(?:\/\/|\*|\/\*)/.test(line);

function hues(file: string): string[] {
	return readFileSync(join(SRC, file), "utf8")
		.split("\n")
		.flatMap((line, i) =>
			comment(line)
				? []
				: [...line.matchAll(HUE), ...line.matchAll(HEX), ...[...line.matchAll(FUNCTION_COLOUR)].filter(chromatic)].map(
						(m) => `${i + 1}: ${m[0]}`,
					),
		);
}

const colourFiles = [
	...[...new Glob("components/**/*.{ts,tsx}").scanSync(SRC)].filter((f) => !/\.test\.|__tests__/.test(f)),
	"utils/agentDisplay.ts",
].sort();

describe("theme tokens", () => {
	test("finds the components", () => {
		expect(files.length).toBeGreaterThan(50);
	});

	test("white on the lamp passes only with its Mono and Phosphor shades", () => {
		expect(whiteOnFill("bg-lamp text-white mono:text-key-text phosphor:text-key-text")).toBe(true);
		expect(whiteOnFill("bg-lamp text-white")).toBe(false);
		expect(whiteOnFill("bg-lamp text-white mono:text-key-text")).toBe(false);
	});

	test("finds the colours it is meant to stop", () => {
		expect(hues("components/terminal-themes.ts").length).toBeGreaterThan(0);
		expect("text-blue-400 light:text-blue-700 hover:bg-red-600/20".match(HUE)).toHaveLength(3);
		expect("text-th-warning bg-danger/10 bg-key".match(HUE)).toBeNull();
		const fns = (text: string) => [...text.matchAll(FUNCTION_COLOUR)].filter(chromatic).length;
		expect(fns('bg-[rgb(59,130,246)] style={{color:"rgba(59, 130, 246, 0.9)"}} text-[hsl(210,80%,50%)]')).toBe(3);
		expect(fns("rgba(0,0,0,0.5) rgb(255 255 255) hsl(0, 0%, 40%)")).toBe(0);
	});

	for (const file of colourFiles) {
		test(`${file} takes its hues from the tokens`, () => {
			const found = hues(file);
			// Where colour is the point, the count is fixed: a colour added beside
			// the swatches is one more to explain, not one more swatch.
			if (file in COLOUR_IS_THE_POINT) expect(found.length).toBe(COLOUR_IS_THE_POINT[file]);
			else if (file in PENDING) expect(found.length).toBeLessThanOrEqual(PENDING[file]);
			else expect(found).toEqual([]);
		});
	}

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
