import { describe, expect, test } from "bun:test";
import {
	drawCountdown,
	drawScan,
	drawSent,
	readWavePalette,
	SENT_LAMP_FROM_RIGHT,
	type WavePalette,
	waveSwing,
} from "./voice-wave";

/** A 2D context that keeps where the lamp was lit and nothing else. */
function recorder() {
	const lamps: number[] = [];
	const glows: number[] = [];
	const strokes: Array<{ from: number; to: number }> = [];
	let from = 0;
	const gradient = { addColorStop: () => {} };
	const g = {
		lineWidth: 1,
		clearRect: () => {},
		createLinearGradient: () => gradient,
		createRadialGradient: (x: number) => {
			glows.push(x);
			return gradient;
		},
		beginPath: () => {},
		moveTo: (x: number) => {
			from = x;
		},
		lineTo: (x: number) => {
			strokes.push({ from, to: x });
		},
		stroke() {
			const last = strokes[strokes.length - 1];
			// The lamp's slit is the only stroke this wide.
			if (this.lineWidth === 2.4 && last) lamps.push((last.from + last.to) / 2);
		},
		fill: () => {},
		arc: () => {},
		save: () => {},
		restore: () => {},
		translate: () => {},
		scale: () => {},
	};
	return { g: g as unknown as CanvasRenderingContext2D, lamps, glows, strokes };
}

const night = readWavePalette(() => "");
const day: WavePalette = { ...night, additive: false, beam: [31, 30, 29], lamp: [214, 32, 18] };
const size = { width: 300, height: 64 };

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

	test("reads the lamp as CSS writes it", () => {
		expect(readWavePalette(tokens({ "--lamp": " rgb(214 32 18)" })).lamp).toEqual([214, 32, 18]);
		expect(readWavePalette(tokens({ "--lamp": "rgb(184, 255, 204)" })).lamp).toEqual([184, 255, 204]);
		expect(readWavePalette(() => "").lamp).toEqual([255, 39, 24]);
	});

	test("one broken neon colour falls back to the whole set, not a gap", () => {
		const palette = readWavePalette(tokens({ "--neon-1": "1 2 3", "--neon-2": "oops" }));
		expect(palette.neon[0]).toEqual([225, 255, 70]);
	});
});

describe("the stages after the voice", () => {
	test("writing down sweeps the middle and never runs towards the send button", () => {
		const { g, lamps } = recorder();
		for (let time = 0; time < 4; time += 0.01) drawScan(g, { ...size, palette: night, time });
		expect(Math.min(...lamps)).toBeGreaterThanOrEqual(size.width * 0.3 - 0.01);
		expect(Math.max(...lamps)).toBeLessThanOrEqual(size.width * 0.7 + 0.01);
		// It goes both ways rather than gathering on one side.
		expect(Math.min(...lamps)).toBeLessThan(size.width * 0.35);
		expect(Math.max(...lamps)).toBeGreaterThan(size.width * 0.65);
	});

	test("with reduced motion the scan stands lit at the centre", () => {
		const { g, lamps } = recorder();
		drawScan(g, { ...size, palette: night, time: null });
		expect(lamps).toEqual([size.width / 2]);
	});

	test("sent runs once from the middle to the button at the right end", () => {
		const { g, lamps } = recorder();
		for (let step = 0; step <= 20; step++) drawSent(g, { ...size, palette: night, done: step / 20 });
		expect(lamps[0]).toBe(size.width / 2);
		for (let i = 1; i < lamps.length; i++) expect(lamps[i]).toBeGreaterThanOrEqual(lamps[i - 1]);
		expect(lamps[lamps.length - 1]).toBe(size.width - SENT_LAMP_FROM_RIGHT);
		const still = recorder();
		drawSent(still.g, { ...size, palette: night, done: null });
		expect(still.lamps).toEqual([lamps[lamps.length - 1]]);
	});

	test("it stops on the button however wide the row is, not on the microphone beside it", () => {
		for (const width of [350, 730]) {
			const { g, lamps } = recorder();
			drawSent(g, { width, height: 44, palette: night, done: 1 });
			expect(width - lamps[0]).toBe(SENT_LAMP_FROM_RIGHT);
		}
	});

	test("on paper the lamp is printed, with no glow spilled", () => {
		const lit = recorder();
		drawScan(lit.g, { ...size, palette: night, time: 1 });
		expect(lit.glows.length).toBeGreaterThan(0);
		const printed = recorder();
		drawScan(printed.g, { ...size, palette: day, time: 1 });
		expect(printed.glows).toEqual([]);
		expect(printed.lamps.length).toBeGreaterThan(0);
	});

	test("the countdown shortens towards the right end and is gone when it runs out", () => {
		const length = (left: number) => {
			const { g, strokes } = recorder();
			drawCountdown(g, { ...size, palette: night, left });
			return strokes.map(({ from, to }) => ({ from, to }));
		};
		expect(length(1)).toEqual([{ from: 0, to: size.width }]);
		expect(length(0.25)).toEqual([{ from: size.width * 0.75, to: size.width }]);
		expect(length(0)).toEqual([]);
	});
});
