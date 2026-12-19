import { describe, expect, test } from "bun:test";
import { ATTR_FAINT, ATTR_INVERSE, COLOR_RGB, paletteColor } from "../../../shared/cellwire";
import { ColorResolver, ensureContrast } from "./theme";

const dark = new ColorResolver({ background: "#1f1e1c", foreground: "#f0efea", light: false });
const light = new ColorResolver({ background: "#faf9f5", foreground: "#4c4f69", ansi: { red: "#d20f39" }, light: true });

describe("ColorResolver", () => {
	test("default colors are the theme's", () => {
		expect(dark.resolve({ fg: 0, bg: 0, attrs: 0 })).toEqual([0xf0efea, 0x1f1e1c]);
	});

	test("the 16 come from the theme, the rest from xterm's 256-color table", () => {
		expect(dark.resolve({ fg: paletteColor(1), bg: 0, attrs: 0 })[0]).toBe(0xcc0000);
		expect(light.resolve({ fg: paletteColor(1), bg: 0, attrs: 0 })[0]).toBe(0xd20f39);
		expect(dark.resolve({ fg: paletteColor(196), bg: 0, attrs: 0 })[0]).toBe(0xff0000);
		expect(dark.resolve({ fg: paletteColor(244), bg: 0, attrs: 0 })[0]).toBe(0x808080);
	});

	test("inverse swaps after resolving", () => {
		expect(dark.resolve({ fg: 0, bg: 0, attrs: ATTR_INVERSE })).toEqual([0x1f1e1c, 0xf0efea]);
	});

	test("light mode lifts a dark RGB background and pulls white text down", () => {
		const [fg, bg] = light.resolve({ fg: COLOR_RGB + 0xffffff, bg: COLOR_RGB + 0x281414, attrs: 0 });
		expect(bg).toBeGreaterThan(0xd00000);
		expect(fg).toBeLessThan(0x404040);
	});

	test("faint text sits halfway to its background", () => {
		expect(dark.resolve({ fg: COLOR_RGB + 0xffffff, bg: COLOR_RGB + 0x000000, attrs: ATTR_FAINT })[0]).toBe(0x808080);
	});
});

describe("ensureContrast matches xterm.js's minimumContrastRatio", () => {
	test("already readable text is left alone", () => {
		expect(ensureContrast(0x000000, 0xffffff, 4.5)).toBe(0x000000);
	});

	test("pale text on a pale ground is darkened in 10% steps until it reads", () => {
		// What xterm.js 6.0.0's rgba.ensureContrastRatio gives for this pair.
		expect(ensureContrast(0xdfdf00, 0xfaf9f5, 4.5)).toBe(0x757500);
	});
});

describe("ColorResolver with a tone", () => {
	const mono = new ColorResolver({
		background: "#0a0a0a",
		foreground: "#f2f2f2",
		ansi: { red: "#737373" },
		light: false,
		tone: "mono",
	});
	const isGrey = (c: number) => ((c >> 16) & 0xff) === ((c >> 8) & 0xff) && ((c >> 8) & 0xff) === (c & 0xff);

	test("the 16 stay the theme's, already in the tone", () => {
		expect(mono.resolve({ fg: paletteColor(1), bg: 0, attrs: 0 })[0]).toBe(0x737373);
	});

	test("the 256-colour cube and truecolour are turned grey", () => {
		expect(isGrey(mono.resolve({ fg: paletteColor(196), bg: 0, attrs: 0 })[0])).toBe(true);
		expect(isGrey(mono.resolve({ fg: COLOR_RGB + 0x22aa44, bg: COLOR_RGB + 0x7a2936, attrs: 0 })[1])).toBe(true);
	});
});
