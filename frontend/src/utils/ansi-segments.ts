import { lightForeground } from "./light-truecolor";
import { toneTextOnGround } from "./terminal-tone";

export interface AnsiSegment {
	text: string;
	/** CSS colors for the dark and the light scheme and the two toned themes; absent for the default. */
	color?: { dark: string; light: string; mono: string; phosphor: string };
	bold?: boolean;
	dim?: boolean;
}

type Rgb = [number, number, number];

/**
 * The 16 ANSI colors as mid tones that read on both themes. A terminal takes
 * them from its palette; a chat card has no palette, and the theme's own
 * colors for these would be a second place to keep in step.
 */
const BASIC: Rgb[] = [
	[110, 110, 110],
	[205, 70, 60],
	[70, 160, 80],
	[190, 150, 40],
	[70, 120, 210],
	[170, 90, 190],
	[50, 160, 170],
	[150, 150, 150],
	[130, 130, 130],
	[230, 95, 85],
	[95, 190, 105],
	[215, 175, 60],
	[105, 150, 235],
	[200, 120, 215],
	[80, 190, 200],
	[190, 190, 190],
];

function xterm256(n: number): Rgb {
	if (n < 16) return BASIC[n];
	if (n >= 232) {
		const v = 8 + (n - 232) * 10;
		return [v, v, v];
	}
	const i = n - 16;
	const step = (c: number) => (c === 0 ? 0 : 55 + c * 40);
	return [step(Math.floor(i / 36)), step(Math.floor(i / 6) % 6), step(i % 6)];
}

const css = ([r, g, b]: Rgb) => `rgb(${r} ${g} ${b})`;
const colorOf = (rgb: Rgb) => ({
	dark: css(rgb),
	light: css(lightForeground(rgb)),
	mono: css(toneTextOnGround(rgb, "mono")),
	phosphor: css(toneTextOnGround(rgb, "phosphor")),
});

// biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences are the input
const ESCAPE = /\x1b\[([\d;?]*)([a-zA-Z])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/**
 * Text with SGR escapes, as runs of one style each. Foreground, bold and dim
 * are kept; backgrounds and every other sequence are dropped, since the card
 * has its own background and no cursor.
 */
export function ansiSegments(input: string): AnsiSegment[] {
	const segments: AnsiSegment[] = [];
	let style: Omit<AnsiSegment, "text"> = {};
	let last = 0;

	const push = (text: string) => {
		if (!text) return;
		const prev = segments[segments.length - 1];
		if (prev && prev.color === style.color && prev.bold === style.bold && prev.dim === style.dim) {
			prev.text += text;
		} else {
			segments.push({ text, ...style });
		}
	};

	for (const match of input.matchAll(ESCAPE)) {
		push(input.slice(last, match.index));
		last = (match.index ?? 0) + match[0].length;
		if (match[2] !== "m") continue;

		const params = (match[1] || "0").split(";").map((p) => Number(p) || 0);
		const next = { ...style };
		for (let i = 0; i < params.length; i++) {
			const p = params[i];
			if (p === 0) {
				delete next.color;
				delete next.bold;
				delete next.dim;
			} else if (p === 1) next.bold = true;
			else if (p === 2) next.dim = true;
			else if (p === 22) {
				delete next.bold;
				delete next.dim;
			} else if (p === 39) delete next.color;
			else if (p >= 30 && p <= 37) next.color = colorOf(BASIC[p - 30]);
			else if (p >= 90 && p <= 97) next.color = colorOf(BASIC[p - 90 + 8]);
			else if (p === 38 || p === 48) {
				const mode = params[i + 1];
				const fg = p === 38;
				if (mode === 2) {
					if (fg) next.color = colorOf([params[i + 2], params[i + 3], params[i + 4]]);
					i += 4;
				} else if (mode === 5) {
					if (fg) next.color = colorOf(xterm256(params[i + 2]));
					i += 2;
				}
			}
		}
		style = next;
	}
	push(input.slice(last));
	return segments;
}
