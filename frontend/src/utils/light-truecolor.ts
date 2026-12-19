/**
 * Colors a program fixed for a dark terminal, turned for a light one.
 *
 * The 16 ANSI colors follow the theme through xterm's palette, but a color
 * given as RGB (`48;2;r;g;b`) or from the 256-color cube (`48;5;n`, n >= 16)
 * is drawn as sent. Claude Code's dark theme sends its diff rows as near-black
 * reds and greens and some text as pure white, so on paper a diff is a stack
 * of dark bars and that text is gone. In light mode a dark background is
 * lifted to a pale wash of the same hue and a very light foreground is pulled
 * down to a dark one; anything in between is left as sent.
 */

export type Rgb = [number, number, number];

function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
	const rn = r / 255;
	const gn = g / 255;
	const bn = b / 255;
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const l = (max + min) / 2;
	if (max === min) return [0, 0, l];
	const d = max - min;
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
	const h =
		max === rn ? ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6 : max === gn ? ((bn - rn) / d + 2) / 6 : ((rn - gn) / d + 4) / 6;
	return [h, s, l];
}

function hslToRgb([h, s, l]: [number, number, number]): Rgb {
	if (s === 0) {
		const v = Math.round(l * 255);
		return [v, v, v];
	}
	const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
	const p = 2 * l - q;
	const hue = (t: number) => {
		const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
		if (u < 1 / 6) return p + (q - p) * 6 * u;
		if (u < 1 / 2) return q;
		if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
		return p;
	};
	return [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)].map((v) => Math.round(v * 255)) as Rgb;
}

/** xterm's 256-color table above the 16 the theme owns. */
export function xterm256(n: number): Rgb {
	if (n >= 232) {
		const v = 8 + (n - 232) * 10;
		return [v, v, v];
	}
	const i = n - 16;
	const step = (c: number) => (c === 0 ? 0 : 55 + c * 40);
	return [step(Math.floor(i / 36)), step(Math.floor(i / 6) % 6), step(i % 6)];
}

const DARK_BG = 0.4;
const LIGHT_FG = 0.6;

export function lightBackground(rgb: Rgb): Rgb {
	const [h, s, l] = rgbToHsl(rgb);
	if (l >= DARK_BG) return rgb;
	return hslToRgb([h, Math.min(s, 0.6), 1 - l * 0.6]);
}

export function lightForeground(rgb: Rgb): Rgb {
	const [h, s, l] = rgbToHsl(rgb);
	if (l <= LIGHT_FG) return rgb;
	return hslToRgb([h, s, Math.max(0.12, 1.05 - l)]);
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: SGR escapes by design.
const SGR = /\x1b\[([0-9;]*)m/g;

/** A fixed colour's replacement: `bg` is true for a background. */
export type ColorMap = (rgb: Rgb, bg: boolean) => Rgb;

function rewriteParams(params: string, map: ColorMap): string {
	const p = params.split(";");
	const out: string[] = [];
	for (let i = 0; i < p.length; i++) {
		const code = p[i];
		if ((code === "38" || code === "48") && p[i + 1] === "2" && i + 4 < p.length) {
			const rgb = [Number(p[i + 2]), Number(p[i + 3]), Number(p[i + 4])] as Rgb;
			if (rgb.some((v) => !Number.isFinite(v))) {
				out.push(code);
				continue;
			}
			const next = map(rgb, code === "48");
			out.push(code, "2", ...next.map(String));
			i += 4;
		} else if ((code === "38" || code === "48") && p[i + 1] === "5" && p[i + 2] !== undefined) {
			const n = Number(p[i + 2]);
			if (Number.isInteger(n) && n >= 16 && n <= 255) {
				const rgb = xterm256(n);
				const next = map(rgb, code === "48");
				if (next.every((v, j) => v === rgb[j])) out.push(code, "5", String(n));
				else out.push(code, "2", ...next.map(String));
			} else {
				out.push(code, "5", p[i + 2]);
			}
			i += 2;
		} else {
			out.push(code);
		}
	}
	return out.join(";");
}

/**
 * One rendered line with every colour fixed by RGB or from the 256-colour
 * cube passed through `map`. The 16 ANSI colours are left to the palette.
 */
export function rewriteLineColors(line: string, map: ColorMap): string {
	if (!line.includes("8;")) return line;
	return line.replace(SGR, (whole, params: string) => {
		if (!/(?:^|;)[34]8;[25];/.test(params)) return whole;
		return `\x1b[${rewriteParams(params, map)}m`;
	});
}

const forLight: ColorMap = (rgb, bg) => (bg ? lightBackground(rgb) : lightForeground(rgb));

/** One rendered line with its fixed dark-terminal colors turned for a light ground. */
export function adaptLineForLight(line: string): string {
	return rewriteLineColors(line, forLight);
}
