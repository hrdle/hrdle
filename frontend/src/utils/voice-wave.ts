/**
 * The light drawn while dictating: a white beam in a coloured glow, with fine
 * strands crossing over it, swinging with the voice.
 */

type Rgb = readonly [number, number, number];

/** Added together on a dark surface, where overlapping light turns white. */
const ON_DARK: readonly Rgb[] = [
	[225, 255, 70],
	[60, 255, 120],
	[50, 235, 255],
	[130, 130, 255],
	[255, 110, 215],
];
/** Deeper, because on a pale surface only colour can set the white beam off. */
const ON_LIGHT: readonly Rgb[] = [
	[190, 215, 0],
	[0, 205, 85],
	[0, 185, 235],
	[105, 85, 250],
	[240, 60, 175],
];

const STRANDS = 16;
/** The glow, from its faint edge inwards: half its thickness in px, and its opacity. */
const GLOW: ReadonlyArray<readonly [number, number]> = [
	[11, 0.04],
	[8.8, 0.05],
	[6.9, 0.07],
	[5.3, 0.09],
	[4, 0.14],
	[2.9, 0.24],
	[1.9, 0.5],
];

/**
 * How far the wave swings for a microphone level, 0 to 1. Speech sits around
 * 0.02 to 0.2 RMS; a quiet room stays under the floor and draws a still beam.
 */
export function waveSwing(rms: number): number {
	return Math.min(1, Math.max(0, (Math.sqrt(rms) - 0.08) * 3.2));
}

interface Frame {
	width: number;
	height: number;
	/** Seconds since the drawing started. */
	time: number;
	/** 0 to 1, as `waveSwing` gives it. */
	swing: number;
	dark: boolean;
}

/**
 * The height of strand `n` at `u`, 0 to 1 across. Strand 0 is the beam. The
 * rest are two sheaves of different wavelength drifting apart, each fanned from
 * a full swing through none to its mirror image: side by side on one wavelength
 * they would close up into a solid ribbon.
 */
function strandY({ width, height, time, swing }: Frame, u: number, n: number): number {
	const waves = 2 * Math.PI * Math.max(1.6, Math.min(3.4, width / 180));
	const envelope = Math.sin(Math.PI * u) ** 1.2;
	const reach = envelope * swing ** 0.65 * height * 0.46;
	const fan = 1 - (2 * Math.floor(n / 2)) / (STRANDS / 2);
	if (n % 2 === 1) {
		return height / 2 + Math.sin(u * waves * 0.7 + time * 2.3 + fan * 0.5) * fan * 0.85 * reach;
	}
	const shape =
		Math.sin(u * waves - time * 4.4) * 0.74 + Math.sin(u * waves * 1.8 + time * 2.9 + n * 0.08) * 0.26;
	return height / 2 + shape * fan * reach;
}

/** The colours across the width, drifting with time and faded out at both ends. */
function spectrum(g: CanvasRenderingContext2D, { width, dark }: Frame, time: number) {
	const colors = dark ? ON_DARK : ON_LIGHT;
	const gradient = g.createLinearGradient(0, 0, width, 0);
	for (let i = 0; i <= 10; i++) {
		const u = i / 10;
		const at = Math.min(1, Math.max(0, u * 0.85 + 0.075 + Math.sin(time * 0.55) * 0.22)) * 4;
		const from = Math.min(3, Math.floor(at));
		const rgb = colors[from].map((c, k) =>
			Math.round(c + (colors[from + 1][k] - c) * (at - from)),
		);
		gradient.addColorStop(u, `rgba(${rgb.join()},${Math.min(1, Math.sin(Math.PI * u) * 3)})`);
	}
	return gradient;
}

export function drawVoiceWave(g: CanvasRenderingContext2D, frame: Frame): void {
	const { width, height, time, swing, dark } = frame;
	g.clearRect(0, 0, width, height);

	const beam: number[] = [];
	for (let x = 0; x <= width; x += 3) beam.push(strandY(frame, x / width, 0));

	g.globalCompositeOperation = dark ? "lighter" : "source-over";
	g.fillStyle = spectrum(g, frame, time);
	for (const [half, opacity] of GLOW) {
		const reach = (i: number) =>
			half * (0.4 + 0.6 * Math.sin((Math.PI * i * 3) / width)) * (0.75 + swing * 0.45);
		g.globalAlpha = opacity * (dark ? 1 : 1.2);
		g.beginPath();
		for (let i = 0; i < beam.length; i++) g.lineTo(i * 3, beam[i] - reach(i));
		for (let i = beam.length - 1; i >= 0; i--) g.lineTo(i * 3, beam[i] + reach(i));
		g.fill();
	}

	g.lineWidth = 0.75;
	for (let n = STRANDS; n > 0; n--) {
		g.strokeStyle = spectrum(g, frame, time + n * 0.35);
		g.globalAlpha = dark ? 0.6 : 0.8;
		g.beginPath();
		for (let x = 0; x <= width; x += 3) g.lineTo(x, strandY(frame, x / width, n));
		g.stroke();
	}

	g.globalCompositeOperation = "source-over";
	g.globalAlpha = 1;
	const white = g.createLinearGradient(0, 0, width, 0);
	white.addColorStop(0, "rgba(255,255,255,0)");
	white.addColorStop(0.15, "rgba(255,255,255,0.97)");
	white.addColorStop(0.85, "rgba(255,255,255,0.97)");
	white.addColorStop(1, "rgba(255,255,255,0)");
	g.strokeStyle = white;
	g.lineWidth = 1.7;
	g.beginPath();
	for (let i = 0; i < beam.length; i++) g.lineTo(i * 3, beam[i]);
	g.stroke();
}
