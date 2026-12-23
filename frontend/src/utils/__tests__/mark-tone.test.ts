import { describe, expect, test } from "bun:test";
import { SESSION_ACCENTS } from "../session-colors";
import { type TerminalTone, toneMarkHex } from "../terminal-tone";

/** `--color-bg` and the brightest ground a mark sits on, `--color-surface-hover`. */
const GROUNDS: Record<TerminalTone, string[]> = {
	mono: ["#050505", "#1a1a1a"],
	phosphor: ["#04140a", "#0e3320"],
};

const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

function contrast(a: string, b: string): number {
	const luminance = (hex: string) => {
		const [r, g, bl] = channels(hex).map((v) => {
			const c = v / 255;
			return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		});
		return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
	};
	const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (light + 0.05) / (dark + 0.05);
}

describe("a mark in Mono and Phosphor", () => {
	for (const tone of ["mono", "phosphor"] as const) {
		for (const [name, hex] of Object.entries(SESSION_ACCENTS)) {
			test(`${name} reads as text on every ground of ${tone}`, () => {
				for (const ground of GROUNDS[tone]) {
					expect(contrast(toneMarkHex(hex, tone), ground)).toBeGreaterThanOrEqual(4.5);
				}
			});
		}
	}

	test("has no hue in Mono", () => {
		for (const hex of Object.values(SESSION_ACCENTS)) {
			expect(new Set(channels(toneMarkHex(hex, "mono"))).size).toBe(1);
		}
	});
});
