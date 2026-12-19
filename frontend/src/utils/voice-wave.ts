/**
 * The light drawn while dictating: a beam in a coloured glow, with fine strands
 * crossing over it, swinging with the voice. The colours are the theme's
 * (`--neon-*`, `--wave-*` and `--lamp` in index.css).
 *
 * Neon is the person's voice and nothing else. What the machine does after it -
 * writing the words down, sending them - is the icon's red lamp, on a beam
 * that no longer moves with sound.
 */

type Rgb = readonly [number, number, number];

/** The wave's colours and how its light is laid down, as the theme sets them. */
export interface WavePalette {
	/** Five colours across the width (`--neon-1` .. `--neon-5`). */
	neon: readonly Rgb[];
	/** The beam through the middle (`--wave-beam`): white light, or ink on paper. */
	beam: Rgb;
	beamAlpha: number;
	/** How strong the glow around the beam is (`--wave-glow`). */
	glow: number;
	/** Added together, so overlaps turn white (`--wave-blend: lighter`); else painted. */
	additive: boolean;
	/** The machine at work (`--lamp`). */
	lamp: Rgb;
}

/** Night's values, for a stylesheet that does not set the tokens. */
const FALLBACK: WavePalette = {
	neon: [
		[225, 255, 70],
		[60, 255, 120],
		[50, 235, 255],
		[130, 130, 255],
		[255, 110, 215],
	],
	beam: [255, 255, 255],
	beamAlpha: 0.97,
	glow: 1,
	additive: true,
	lamp: [255, 39, 24],
};

function parseRgb(value: string): Rgb | null {
	const parts = value.trim().split(/[\s,]+/).map(Number);
	if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
	return [parts[0], parts[1], parts[2]];
}

/** A colour as CSS writes it, `rgb(255 39 24)` or `rgb(255, 39, 24)`. */
function parseCssRgb(value: string): Rgb | null {
	const match = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(value);
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function parseNumber(value: string, fallback: number): number {
	const n = Number.parseFloat(value);
	return Number.isFinite(n) ? n : fallback;
}

/** The palette from the theme's tokens: `read` is `getPropertyValue` on the root's style. */
export function readWavePalette(read: (name: string) => string): WavePalette {
	const neon = [1, 2, 3, 4, 5].map((i) => parseRgb(read(`--neon-${i}`)));
	return {
		neon: neon.every((c) => c) ? (neon as Rgb[]) : FALLBACK.neon,
		beam: parseRgb(read("--wave-beam")) ?? FALLBACK.beam,
		beamAlpha: parseNumber(read("--wave-beam-alpha"), FALLBACK.beamAlpha),
		glow: parseNumber(read("--wave-glow"), FALLBACK.glow),
		additive: (read("--wave-blend").trim() || "lighter") === "lighter",
		lamp: parseCssRgb(read("--lamp")) ?? FALLBACK.lamp,
	};
}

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
	palette: WavePalette;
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
function spectrum(g: CanvasRenderingContext2D, { width, palette }: Frame, time: number) {
	const colors = palette.neon;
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
	const { width, height, time, swing, palette } = frame;
	const { additive } = palette;
	g.clearRect(0, 0, width, height);

	const beam: number[] = [];
	for (let x = 0; x <= width; x += 3) beam.push(strandY(frame, x / width, 0));

	g.globalCompositeOperation = additive ? "lighter" : "source-over";
	g.fillStyle = spectrum(g, frame, time);
	for (const [half, opacity] of GLOW) {
		const reach = (i: number) =>
			half * (0.4 + 0.6 * Math.sin((Math.PI * i * 3) / width)) * (0.75 + swing * 0.45);
		g.globalAlpha = opacity * palette.glow;
		g.beginPath();
		for (let i = 0; i < beam.length; i++) g.lineTo(i * 3, beam[i] - reach(i));
		for (let i = beam.length - 1; i >= 0; i--) g.lineTo(i * 3, beam[i] + reach(i));
		g.fill();
	}

	g.lineWidth = 0.75;
	for (let n = STRANDS; n > 0; n--) {
		g.strokeStyle = spectrum(g, frame, time + n * 0.35);
		g.globalAlpha = additive ? 0.6 : 0.8;
		g.beginPath();
		for (let x = 0; x <= width; x += 3) g.lineTo(x, strandY(frame, x / width, n));
		g.stroke();
	}

	g.globalCompositeOperation = "source-over";
	g.globalAlpha = 1;
	const beamColor = palette.beam.join();
	const beamFill = g.createLinearGradient(0, 0, width, 0);
	beamFill.addColorStop(0, `rgba(${beamColor},0)`);
	beamFill.addColorStop(0.15, `rgba(${beamColor},${palette.beamAlpha})`);
	beamFill.addColorStop(0.85, `rgba(${beamColor},${palette.beamAlpha})`);
	beamFill.addColorStop(1, `rgba(${beamColor},0)`);
	g.strokeStyle = beamFill;
	g.lineWidth = additive ? 1.7 : 1.4;
	g.beginPath();
	for (let i = 0; i < beam.length; i++) g.lineTo(i * 3, beam[i]);
	g.stroke();
}

interface Still {
	width: number;
	height: number;
	palette: WavePalette;
}

/** A straight beam, faded in and out at the ends, at `alpha` of the theme's own. */
function line(g: CanvasRenderingContext2D, { width, height, palette }: Still, alpha: number) {
	const color = palette.beam.join();
	const a = palette.beamAlpha * alpha;
	const fill = g.createLinearGradient(0, 0, width, 0);
	fill.addColorStop(0, `rgba(${color},0)`);
	fill.addColorStop(0.15, `rgba(${color},${a})`);
	fill.addColorStop(0.85, `rgba(${color},${a})`);
	fill.addColorStop(1, `rgba(${color},0)`);
	g.globalCompositeOperation = "source-over";
	g.globalAlpha = 1;
	g.strokeStyle = fill;
	g.lineWidth = palette.additive ? 1.2 : 1;
	g.beginPath();
	g.moveTo(0, height / 2);
	g.lineTo(width, height / 2);
	g.stroke();
}

/** The microphone open and nothing heard: a line that does not move. */
export function drawStillLine(g: CanvasRenderingContext2D, frame: Still): void {
	g.clearRect(0, 0, frame.width, frame.height);
	line(g, frame, 0.45);
}

/**
 * The icon's lamp lit at `x`: a short bright slit, and where light adds up, the
 * glow it spills. Printed (Day) it is the slit alone.
 */
function lampAt(g: CanvasRenderingContext2D, { width, height, palette }: Still, x: number, strength: number) {
	const y = height / 2;
	const rgb = palette.lamp.join();
	if (palette.additive) {
		g.globalCompositeOperation = "lighter";
		for (const [r, opacity] of [
			[30, 0.05],
			[20, 0.08],
			[12, 0.13],
			[7, 0.22],
			[4, 0.4],
		] as const) {
			const glow = g.createRadialGradient(x, y, 0, x, y, r * 2.4);
			glow.addColorStop(0, `rgba(${rgb},${opacity * strength})`);
			glow.addColorStop(1, `rgba(${rgb},0)`);
			g.fillStyle = glow;
			g.save();
			g.translate(x, y);
			g.scale(1, 1 / 2.4);
			g.translate(-x, -y);
			g.beginPath();
			g.arc(x, y, r * 2.4, 0, 2 * Math.PI);
			g.fill();
			g.restore();
		}
	}
	g.globalCompositeOperation = "source-over";
	const half = Math.max(10, width * 0.07);
	// Light this bright burns white at its heart; ink on paper stays its colour.
	const core = palette.additive ? palette.lamp.map((c) => Math.round(c + (255 - c) * 0.85)).join() : rgb;
	const slit = g.createLinearGradient(x - half, 0, x + half, 0);
	slit.addColorStop(0, `rgba(${rgb},0)`);
	slit.addColorStop(0.35, `rgba(${rgb},${0.9 * strength})`);
	slit.addColorStop(0.5, `rgba(${core},${strength})`);
	slit.addColorStop(0.65, `rgba(${rgb},${0.9 * strength})`);
	slit.addColorStop(1, `rgba(${rgb},0)`);
	g.strokeStyle = slit;
	g.globalAlpha = 1;
	g.lineWidth = 2.4;
	g.beginPath();
	g.moveTo(x - half, y);
	g.lineTo(x + half, y);
	g.stroke();
}

/** One pass of the scan, 0 to 1 and back, easing at the ends: a period is one way. */
function ping(time: number, period: number): number {
	let u = (((time / period) % 2) + 2) % 2;
	if (u > 1) u = 2 - u;
	return 0.5 - 0.5 * Math.cos(Math.PI * u);
}

const SCAN_PERIOD_S = 0.8;

/**
 * Writing the words down: the lamp sweeps back and forth over the middle of
 * where the voice was, and never runs towards the send button - nothing has
 * been decided about sending yet. `time` null draws it standing at the centre.
 */
export function drawScan(g: CanvasRenderingContext2D, frame: Still & { time: number | null }): void {
	const { width, height, time } = frame;
	g.clearRect(0, 0, width, height);
	line(g, frame, 0.15);
	const across = (t: number) => width * 0.3 + ping(t, SCAN_PERIOD_S) * width * 0.4;
	if (time === null) {
		lampAt(g, frame, width / 2, 1);
		return;
	}
	for (let k = 5; k >= 0; k--) lampAt(g, frame, across(time - k * 0.05), k ? (0.16 * (6 - k)) / 5 : 1);
}

/**
 * The words are in the draft and go out when this runs out: a beam that
 * shortens towards the send button. `left` is the part still to run, 1 to 0.
 */
export function drawCountdown(g: CanvasRenderingContext2D, frame: Still & { left: number }): void {
	const { width, height, left } = frame;
	g.clearRect(0, 0, width, height);
	if (left <= 0) return;
	const from = width * (1 - Math.min(1, left));
	const color = frame.palette.beam.join();
	const a = frame.palette.beamAlpha;
	const fill = g.createLinearGradient(from, 0, width, 0);
	fill.addColorStop(0, `rgba(${color},0)`);
	fill.addColorStop(Math.min(1, 24 / Math.max(1, width - from)), `rgba(${color},${a})`);
	fill.addColorStop(1, `rgba(${color},${a})`);
	g.globalCompositeOperation = "source-over";
	g.globalAlpha = 1;
	g.strokeStyle = fill;
	g.lineWidth = frame.palette.additive ? 1.7 : 1.4;
	g.beginPath();
	g.moveTo(from, height / 2);
	g.lineTo(width, height / 2);
	g.stroke();
}

/**
 * Where the button at the end of the composer's bottom row has its centre,
 * from the row's right edge: a fixed size, so not a share of the width - on a
 * tablet's wider row a share lands on the microphone instead.
 */
export const SENT_LAMP_FROM_RIGHT = 18;

/**
 * Sent: the lamp runs once from the middle to the send button at the right
 * end, gathering speed, over what is left of the beam. `done` is 0 to 1; null
 * draws it standing at the button.
 */
export function drawSent(g: CanvasRenderingContext2D, frame: Still & { done: number | null }): void {
	const { width, height, done } = frame;
	g.clearRect(0, 0, width, height);
	const lampEnd = width - SENT_LAMP_FROM_RIGHT;
	if (done === null) {
		lampAt(g, frame, lampEnd, 1);
		return;
	}
	line(g, frame, 0.18 * (1 - done));
	lampAt(g, frame, width * 0.5 + done * done * (lampEnd - width * 0.5), 1 - done * 0.3);
}
