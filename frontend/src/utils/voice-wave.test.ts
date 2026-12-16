import { describe, expect, test } from "bun:test";
import { waveSwing } from "./voice-wave";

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
