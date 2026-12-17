/**
 * Whether a sound could be someone talking.
 *
 * A microphone left open hears doors, coughs and the chime of a notification,
 * and a transcriber given one of those writes a word of its own: a chime came
 * back as "pull request", a door as the name of a program. Sent by itself,
 * that is an instruction nobody gave.
 *
 * Vowels are what tells speech apart: they repeat at the pitch of a voice. A
 * chime repeats faster than any voice does, and a knock does not repeat.
 */

/** Enough for pitch, and cheap: two minutes are judged in a fraction of a second. */
const RATE = 8000;
const HOP_MS = 20;
const FRAME = (RATE * 40) / 1000;
const HOP = (RATE * HOP_MS) / 1000;

const LOWEST_VOICE_HZ = 70;
const HIGHEST_VOICE_HZ = 450;
const LONGEST_LAG = Math.ceil(RATE / LOWEST_VOICE_HZ);
const SHORTEST_LAG = 3;

/** How closely one period must resemble the next. */
const REPEATS = 0.5;
/** A peak this close to the highest is the same tone; the first of them is its period. */
const SAME_PEAK = 0.9;

/**
 * Only what stands out is judged: not far under the loudest moment, and clear
 * of the room, which is what an utterance ends in. The room's own hum, counted,
 * would pass for a whisper.
 */
const BELOW_LOUDEST = 10 ** (-25 / 20);
const ABOVE_ROOM = 10 ** (8 / 20);
const ROOM_FRAMES = 500 / HOP_MS;
const FLOOR = 0.002;

/** How far a voice's pitch moves from one frame to the next. Noise lands anywhere. */
const GLIDE = 1.2;

/** The shortest "yes" holds its pitch this long; a knock or a chime never does. */
const VOICED_MS = 40;
/** A whisper has no pitch. Breath lasting this long is let through as one; a cough is shorter. */
const WHISPER_MS = 800;

function decimate(samples: Float32Array, rate: number): Float32Array {
	const step = rate / RATE;
	const out = new Float32Array(Math.floor(samples.length / step));
	for (let i = 0; i < out.length; i++) {
		const from = Math.floor(i * step);
		const to = Math.max(from + 1, Math.floor((i + 1) * step));
		let sum = 0;
		for (let j = from; j < to; j++) sum += samples[j];
		out[i] = sum / (to - from);
	}
	return out;
}

/**
 * With the low end turned down. A thud is nearly all low end, and slow enough
 * waves repeat well enough to be taken for a deep voice; a voice has overtones.
 */
function sharpened(x: Float32Array): Float32Array {
	return x.map((v, i) => (i === 0 ? 0 : v - 0.8 * x[i - 1]));
}

const loudness = (x: Float32Array, at: number) => {
	let sum = 0;
	for (let i = at; i < at + FRAME; i++) sum += x[i] * x[i];
	return Math.sqrt(sum / FRAME);
};

/** What the frame at `at` repeats at, in Hz; null when it does not repeat. */
function pitchAt(x: Float32Array, at: number): number | null {
	const alike = new Float32Array(LONGEST_LAG + 2);
	let highest = 0;
	for (let lag = SHORTEST_LAG - 1; lag < alike.length; lag++) {
		let cross = 0;
		let a = 0;
		let b = 0;
		for (let i = at; i < at + FRAME - lag; i++) {
			cross += x[i] * x[i + lag];
			a += x[i] * x[i];
			b += x[i + lag] * x[i + lag];
		}
		alike[lag] = a > 0 && b > 0 ? cross / Math.sqrt(a * b) : 0;
	}
	const isPeak = (lag: number) =>
		alike[lag] >= alike[lag - 1] && alike[lag] >= alike[lag + 1];
	for (let lag = SHORTEST_LAG; lag <= LONGEST_LAG; lag++) {
		if (isPeak(lag)) highest = Math.max(highest, alike[lag]);
	}
	if (highest < REPEATS) return null;
	for (let lag = SHORTEST_LAG; lag <= LONGEST_LAG; lag++) {
		if (isPeak(lag) && alike[lag] >= highest * SAME_PEAK) return RATE / lag;
	}
	return null;
}

export function soundsSpoken(samples: Float32Array, sampleRate: number): boolean {
	const x = decimate(samples, sampleRate);
	const levels: number[] = [];
	for (let at = 0; at + FRAME <= x.length; at += HOP) levels.push(loudness(x, at));
	if (levels.length === 0) return false;
	const last = levels.slice(-ROOM_FRAMES).sort((a, b) => a - b);
	const room = last[Math.floor(last.length / 2)];
	const loudest = levels.reduce((a, b) => Math.max(a, b));
	const line = Math.max(FLOOR, loudest * BELOW_LOUDEST, room * ABOVE_ROOM);
	const sharp = sharpened(x);

	let voicedMs = 0;
	let breathMs = 0;
	let before: number | null = null;
	for (const [i, level] of levels.entries()) {
		const pitch = level < line ? null : pitchAt(sharp, i * HOP);
		const held = pitch !== null && before !== null && Math.max(pitch / before, before / pitch) < GLIDE;
		before = pitch;
		if (level < line) continue;
		if (pitch === null) breathMs += HOP_MS;
		else if (held && pitch <= HIGHEST_VOICE_HZ) voicedMs += HOP_MS;
		if (voicedMs >= VOICED_MS || breathMs >= WHISPER_MS) return true;
	}
	return false;
}
