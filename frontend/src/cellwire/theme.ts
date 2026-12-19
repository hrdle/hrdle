import { COLOR_RGB, type CellStyle, ATTR_FAINT, ATTR_INVERSE } from "../../../shared/cellwire";
import { lightBackground, lightForeground, xterm256 } from "../utils/light-truecolor";
import { type TerminalTone, toneRgb } from "../utils/terminal-tone";

/** xterm.js's default 16 colors, which the dark theme leaves in place. */
const XTERM_ANSI = [
	"#2e3436", "#cc0000", "#4e9a06", "#c4a000", "#3465a4", "#75507b", "#06989a", "#d3d7cf",
	"#555753", "#ef2929", "#8ae234", "#fce94f", "#729fcf", "#ad7fa8", "#34e2e2", "#eeeeec",
];

const ANSI_NAMES = [
	"black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
	"brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

export interface TerminalTheme {
	background: string;
	foreground: string;
	/** The 16 ANSI colors by xterm's names; absent ones keep xterm's own. */
	ansi?: Partial<Record<(typeof ANSI_NAMES)[number], string>>;
	/** Light mode: colors fixed for a dark terminal are turned, and text kept readable. */
	light: boolean;
	/** Mono or Phosphor: every fixed color is turned into the tone (utils/terminal-tone), and text kept readable. */
	tone?: TerminalTone | null;
}

const hex = (css: string): number => Number.parseInt(css.replace("#", "").slice(0, 6), 16);
const rgbOf = (c: number): [number, number, number] => [(c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff];
const ofRgb = ([r, g, b]: [number, number, number]): number => (r << 16) | (g << 8) | b;

function luminance(c: number): number {
	const ch = (v: number) => {
		const s = v / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return ch((c >> 16) & 0xff) * 0.2126 + ch((c >> 8) & 0xff) * 0.7152 + ch(c & 0xff) * 0.0722;
}

function ratio(a: number, b: number): number {
	const la = luminance(a);
	const lb = luminance(b);
	return la < lb ? (lb + 0.05) / (la + 0.05) : (la + 0.05) / (lb + 0.05);
}

function shift(fg: number, bg: number, target: number, up: boolean): number {
	let [r, g, b] = rgbOf(fg);
	let c = ofRgb([r, g, b]);
	while (ratio(c, bg) < target && (up ? r < 255 || g < 255 || b < 255 : r > 0 || g > 0 || b > 0)) {
		if (up) {
			r = Math.min(255, r + Math.ceil((255 - r) * 0.1));
			g = Math.min(255, g + Math.ceil((255 - g) * 0.1));
			b = Math.min(255, b + Math.ceil((255 - b) * 0.1));
		} else {
			r -= Math.ceil(r * 0.1);
			g -= Math.ceil(g * 0.1);
			b -= Math.ceil(b * 0.1);
		}
		c = ofRgb([r, g, b]);
	}
	return c;
}

/** xterm.js's `minimumContrastRatio`, so text reads the same as it did there. */
export function ensureContrast(fg: number, bg: number, target: number): number {
	if (target <= 1 || ratio(fg, bg) >= target) return fg;
	const darker = luminance(fg) < luminance(bg);
	const a = shift(fg, bg, target, !darker);
	if (ratio(a, bg) >= target) return a;
	const b = shift(fg, bg, target, darker);
	return ratio(a, bg) > ratio(b, bg) ? a : b;
}

const mix = (a: number, b: number, t: number): number => {
	const ch = (s: number) => Math.round(((a >> s) & 0xff) * (1 - t) + ((b >> s) & 0xff) * t) << s;
	return ch(16) | ch(8) | ch(0);
};

/**
 * Turns cellwire colors into RGB the way the xterm.js page did: the 16 ANSI
 * colors from the theme, the rest of the 256 from xterm's table, and in
 * light mode the fixed colors a dark-terminal program chose turned for a
 * light ground, with text held to a 4.5 contrast ratio.
 */
export class ColorResolver {
	readonly fg: number;
	readonly bg: number;
	private readonly palette = new Uint32Array(256);
	private readonly cache = new Map<number, number>();

	constructor(readonly theme: TerminalTheme) {
		this.fg = hex(theme.foreground);
		this.bg = hex(theme.background);
		for (let i = 0; i < 16; i++) this.palette[i] = hex(theme.ansi?.[ANSI_NAMES[i]] ?? XTERM_ANSI[i]);
		for (let i = 16; i < 256; i++) this.palette[i] = ofRgb(xterm256(i));
	}

	private color(code: number, isFg: boolean): number {
		if (code === 0) return isFg ? this.fg : this.bg;
		const tone = this.theme.tone;
		if (code < COLOR_RGB) {
			const index = code - 1;
			const c = this.palette[index];
			if (index < 16) return c;
			if (tone) return ofRgb(toneRgb(rgbOf(c), tone));
			if (!this.theme.light) return c;
			return ofRgb(isFg ? lightForeground(rgbOf(c)) : lightBackground(rgbOf(c)));
		}
		const c = code - COLOR_RGB;
		if (tone) return ofRgb(toneRgb(rgbOf(c), tone));
		if (!this.theme.light) return c;
		return ofRgb(isFg ? lightForeground(rgbOf(c)) : lightBackground(rgbOf(c)));
	}

	/** A style's drawn colors as [fg, bg], cached per style table entry by the caller's key. */
	resolve(style: CellStyle): [number, number] {
		let fg = this.color(style.fg, true);
		let bg = this.color(style.bg, false);
		if (style.attrs & ATTR_INVERSE) [fg, bg] = [bg, fg];
		if (this.theme.light || this.theme.tone) {
			const key = fg * 0x1000000 + bg;
			let adjusted = this.cache.get(key);
			if (adjusted === undefined) {
				adjusted = ensureContrast(fg, bg, 4.5);
				this.cache.set(key, adjusted);
			}
			fg = adjusted;
		}
		if (style.attrs & ATTR_FAINT) fg = mix(fg, bg, 0.5);
		return [fg, bg];
	}
}
