import { type ColorMap, type Rgb, rewriteLineColors } from "./light-truecolor";

/**
 * The terminal in Mono and Phosphor: every colour a program draws becomes a
 * grey, or a green of the G2's phosphor, so the pane has no hue the rest of
 * the screen lacks.
 *
 * Brightness is all that is left to tell colours apart, and luminance alone
 * does not do it: Claude Code's added and removed diff rows are a green and a
 * red of the same luminance, and would turn into one grey. So a colour's hue
 * moves its level - towards green brighter, towards red and magenta darker -
 * by as much as it is saturated, and a red that meant "removed" still reads
 * apart from a green that meant "added".
 */
export type TerminalTone = "mono" | "phosphor";

export function currentTone(): TerminalTone | null {
	const palette = document.documentElement.getAttribute("data-palette");
	return palette === "mono" || palette === "phosphor" ? palette : null;
}

/** Phosphor's ramp from the unlit tube to the brightest trace. */
const PHOSPHOR_RAMP: ReadonlyArray<readonly [number, Rgb]> = [
	[0, [2, 12, 6]],
	[0.6, [93, 220, 134]],
	[1, [216, 255, 228]],
];

/** The tone's colour at a level from 0 (ground) to 1 (brightest). */
export function toneAt(level: number, tone: TerminalTone): Rgb {
	const t = Math.min(1, Math.max(0, level));
	if (tone === "mono") {
		const v = Math.round(t * 255);
		return [v, v, v];
	}
	for (let i = 1; i < PHOSPHOR_RAMP.length; i++) {
		const [at, to] = PHOSPHOR_RAMP[i];
		const [from, base] = PHOSPHOR_RAMP[i - 1];
		if (t <= at) {
			const u = (t - from) / (at - from);
			return base.map((c, k) => Math.round(c + (to[k] - c) * u)) as Rgb;
		}
	}
	return [...PHOSPHOR_RAMP[PHOSPHOR_RAMP.length - 1][1]] as Rgb;
}

/** How far a colour's hue moves its level, per unit of saturation. */
const HUE_SHIFT = 0.25;

/** The level a colour keeps: its brightness, moved by its hue. */
export function toneLevel([r, g, b]: Rgb): number {
	const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	if (max === min) return luma;
	const d = max - min;
	const hue =
		max === r ? ((g - b) / d + (g < b ? 6 : 0)) * 60 : max === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
	// Peaks a little past green and bottoms out at magenta, red close behind.
	const direction = Math.cos(((hue - 140) * Math.PI) / 180);
	return luma + (d / 255) * HUE_SHIFT * direction;
}

/**
 * A colour in the tone, foreground or background alike. Whether text reads on
 * the cell under it is not decided here: the terminal holds every cell to a
 * 4.5 contrast ratio in these looks (`terminalContrast`), as it does in light
 * mode, because only the renderer knows which background a run of text sits
 * on - and a 16-colour background shares its palette entry with the same
 * colour as text, so no table chosen here could suit both.
 */
export function toneRgb(rgb: Rgb, tone: TerminalTone): Rgb {
	return toneAt(toneLevel(rgb), tone);
}

/**
 * Where text on the chat's own ground starts. There is no cell background to
 * hold it against, and a pure red or blue has hardly any brightness of its
 * own, so the text is squeezed into the upper part of the ramp, keeping its
 * order.
 */
const TEXT_FLOOR = 0.4;

export function toneTextOnGround(rgb: Rgb, tone: TerminalTone): Rgb {
	const level = Math.min(1, Math.max(0, toneLevel(rgb)));
	return toneAt(TEXT_FLOOR + (1 - TEXT_FLOOR) * level, tone);
}

const hexOf = (rgb: Rgb) => `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;

function mapHex(hex: string, map: (rgb: Rgb) => Rgb): string {
	const n = Number.parseInt(hex.replace("#", "").slice(0, 6), 16);
	if (!Number.isFinite(n)) return hex;
	return hexOf(map([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]));
}

/** A surface colour (a background) in the tone. */
export function toneHex(hex: string, tone: TerminalTone): string {
	return mapHex(hex, (rgb) => toneRgb(rgb, tone));
}

/**
 * A mark (a thin line, a dot, a name) in the tone. It takes the text's floor:
 * as a surface, Mono's red would be a line 2.8:1 against the ground.
 */
export function toneMarkHex(hex: string, tone: TerminalTone): string {
	return mapHex(hex, (rgb) => toneTextOnGround(rgb, tone));
}

type AnsiName =
	| "black"
	| "red"
	| "green"
	| "yellow"
	| "blue"
	| "magenta"
	| "cyan"
	| "white"
	| "brightBlack"
	| "brightRed"
	| "brightGreen"
	| "brightYellow"
	| "brightBlue"
	| "brightMagenta"
	| "brightCyan"
	| "brightWhite";

/**
 * The 16 colours by level rather than by `toneLevel`, so each one is placed
 * deliberately: red darkest of the hues, then blue, magenta, white, green,
 * cyan, yellow, and each bright a step above its plain colour.
 */
const ANSI_LEVELS: Record<AnsiName, number> = {
	black: 0.22,
	red: 0.45,
	blue: 0.53,
	magenta: 0.61,
	white: 0.72,
	green: 0.78,
	cyan: 0.85,
	yellow: 0.93,
	brightBlack: 0.36,
	brightRed: 0.55,
	brightBlue: 0.63,
	brightMagenta: 0.67,
	brightWhite: 1,
	brightGreen: 0.86,
	brightCyan: 0.9,
	brightYellow: 0.97,
};

export function toneAnsi(tone: TerminalTone): Record<AnsiName, string> {
	const out = {} as Record<AnsiName, string>;
	for (const [name, level] of Object.entries(ANSI_LEVELS) as [AnsiName, number][]) {
		out[name] = hexOf(toneAt(level, tone));
	}
	return out;
}

/** The pane itself: ground, text, cursor and selection. */
export const TONE_BASE: Record<
	TerminalTone,
	{ background: string; foreground: string; selection: string }
> = {
	mono: { background: "#0a0a0a", foreground: "#f2f2f2", selection: "rgba(255, 255, 255, 0.3)" },
	phosphor: {
		background: "#04140a",
		foreground: "#9dffbe",
		selection: "rgba(157, 255, 190, 0.3)",
	},
};

/** One rendered line with every fixed colour turned into the tone. */
export function toneLine(line: string, tone: TerminalTone): string {
	const map: ColorMap = (rgb) => toneRgb(rgb, tone);
	return rewriteLineColors(line, map);
}
