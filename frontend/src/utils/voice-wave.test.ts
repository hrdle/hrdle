import { describe, expect, test } from "bun:test";
import { readWavePalette, waveSwing } from "./voice-wave";

describe("waveSwing", () => {
	test("a quiet room draws a still beam", () => {
		expect(waveSwing(0)).toBe(0);
		expect(waveSwing(0.005)).toBe(0);
	});

	test("speech moves it, louder further, and never past the edge", () => {
		expect(waveSwing(0.02)).toBeGreaterThan(0.1);
		expect(waveSwing(0.1)).toBeGreaterThan(waveSwing(0.02));
		expect(waveSwing(1)).toBe(1);
	});
});

describe("readWavePalette", () => {
	const tokens = (values: Record<string, string>) => (name: string) => values[name] ?? "";

	test("reads the theme's neon, beam and blend", () => {
		const palette = readWavePalette(
			tokens({
				"--neon-1": "190 215 0",
				"--neon-2": " 0 205 85",
				"--neon-3": "0, 185, 235",
				"--neon-4": "105 85 250",
				"--neon-5": "240 60 175",
				"--wave-beam": "31 30 29",
				"--wave-beam-alpha": "0.8",
				"--wave-glow": "1.2",
				"--wave-blend": " source-over",
			}),
		);
		expect(palette.neon[0]).toEqual([190, 215, 0]);
		expect(palette.neon[2]).toEqual([0, 185, 235]);
		expect(palette.beam).toEqual([31, 30, 29]);
		expect(palette.beamAlpha).toBe(0.8);
		expect(palette.glow).toBe(1.2);
		expect(palette.additive).toBe(false);
	});

	test("a stylesheet without the tokens still draws Night's light", () => {
		const palette = readWavePalette(() => "");
		expect(palette.neon).toHaveLength(5);
		expect(palette.beam).toEqual([255, 255, 255]);
		expect(palette.additive).toBe(true);
	});

	test("one broken neon colour falls back to the whole set, not a gap", () => {
		const palette = readWavePalette(tokens({ "--neon-1": "1 2 3", "--neon-2": "oops" }));
		expect(palette.neon[0]).toEqual([225, 255, 70]);
	});
});
