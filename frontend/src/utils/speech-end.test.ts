import { describe, expect, test } from "bun:test";
import { SPEECH_NOT_STARTED, type SpeechEndState, hasEnded, hear } from "./speech-end";

/** What an AudioWorklet chunk of 1024 samples lasts at 48kHz. */
const CHUNK_MS = 1024 / 48;

const amplitude = (db: number) => 10 ** (db / 20);

/** Repeatable, so a failure is the same failure twice. */
function noise(seed: number) {
	let x = seed;
	return () => {
		x = (x * 1103515245 + 12345) % 2147483648;
		return x / 2147483648;
	};
}

interface Part {
	ms: number;
	/** The room, in dBFS, and how far it wanders to each side. */
	room: number;
	wander?: number;
	/** The speaker's loudest, when someone is speaking. */
	voice?: number;
}

/**
 * Speech the way it reads on a level meter: syllables of about 150ms with a
 * dip after each, a short pause every second or so, and the last words of a
 * stretch trailing off.
 */
function* levels(parts: Part[], seed = 7): Generator<number> {
	const random = noise(seed);
	for (const { ms, room, wander = 1.5, voice } of parts) {
		for (let at = 0; at < ms; at += CHUNK_MS) {
			const hum = amplitude(room + (random() * 2 - 1) * wander);
			let spoken = 0;
			if (voice !== undefined) {
				const gap = at % 1300 > 1080;
				const dip = at % 150 > 115;
				const trailing = ms - at < 500 ? 12 : 0;
				if (!gap) spoken = amplitude(voice - trailing - (dip ? 18 : 0) - random() * 5);
			}
			yield Math.hypot(hum, spoken);
		}
	}
}

/** Feed it all in, and note when the silence first reached `silenceMs`. */
function listen(parts: Part[], silenceMs = 2000, seed = 7) {
	let state: SpeechEndState = SPEECH_NOT_STARTED;
	let at = 0;
	let endedAt: number | null = null;
	let longestQuiet = 0;
	for (const level of levels(parts, seed)) {
		state = hear(state, level, CHUNK_MS);
		at += CHUNK_MS;
		longestQuiet = Math.max(longestQuiet, state.quietMs);
		if (endedAt === null && hasEnded(state, silenceMs)) endedAt = at;
	}
	return { state, endedAt, longestQuiet };
}

describe("the end of speech", () => {
	test("silence before the first word is not counted", () => {
		const { state, endedAt } = listen([{ ms: 12_000, room: -60 }]);
		expect(state.phase).toBe("waiting");
		expect(state.quietMs).toBe(0);
		expect(state.waitedMs).toBeGreaterThan(11_800);
		expect(endedAt).toBeNull();
	});

	test("a microphone that hands over zeros is a silent one", () => {
		let state = SPEECH_NOT_STARTED;
		for (let i = 0; i < 100; i++) state = hear(state, 0, CHUNK_MS);
		expect(state.phase).toBe("waiting");
		expect(state.waitedMs).toBeGreaterThan(2000);
	});

	test("opening on zeros does not make the room sound like a voice", () => {
		let state = SPEECH_NOT_STARTED;
		for (let i = 0; i < 20; i++) state = hear(state, 0, CHUNK_MS);
		for (const level of levels([{ ms: 8000, room: -40 }])) state = hear(state, level, CHUNK_MS);
		expect(state.phase).toBe("waiting");
	});

	test("speech and then silence ends about the silence asked for after the last word", () => {
		for (const silenceMs of [1500, 2000, 3000]) {
			const { endedAt } = listen(
				[
					{ ms: 1500, room: -60 },
					{ ms: 4000, room: -60, voice: -22 },
					{ ms: 6000, room: -60 },
				],
				silenceMs,
			);
			expect(endedAt).toBeGreaterThan(5500 + silenceMs - 300);
			expect(endedAt).toBeLessThan(5500 + silenceMs + 300);
		}
	});

	test("talking from the very first moment is heard", () => {
		const { endedAt } = listen([
			{ ms: 3000, room: -55, voice: -22 },
			{ ms: 4000, room: -55 },
		]);
		expect(endedAt).toBeGreaterThan(4700);
		expect(endedAt).toBeLessThan(5400);
	});

	test("one short word as the microphone opens is heard once it is over", () => {
		const { endedAt } = listen([
			{ ms: 350, room: -20 },
			{ ms: 4000, room: -60 },
		]);
		expect(endedAt).toBeGreaterThan(2200);
		expect(endedAt).toBeLessThan(2600);
	});

	test("a noise suppressor settling in is not a word", () => {
		for (const raw of [-52, -45, -38]) {
			const { state } = listen([
				{ ms: 900, room: raw },
				{ ms: 8000, room: -66 },
			]);
			expect(state.phase).toBe("waiting");
		}
	});

	test("a pause to think starts the count and the next words start it over", () => {
		const { endedAt, longestQuiet } = listen([
			{ ms: 1000, room: -60 },
			{ ms: 2500, room: -60, voice: -24 },
			{ ms: 1600, room: -60 },
			{ ms: 2500, room: -60, voice: -24 },
			{ ms: 3000, room: -60 },
		]);
		expect(longestQuiet).toBeGreaterThan(1300);
		expect(endedAt).toBeGreaterThan(9200);
	});

	test("a short answer counts as speech", () => {
		const { endedAt } = listen([
			{ ms: 1500, room: -60 },
			{ ms: 350, room: -60, voice: -12 },
			{ ms: 3500, room: -60 },
		]);
		expect(endedAt).not.toBeNull();
	});

	test("a loud room neither keeps it open nor is taken for speech", () => {
		for (const seed of [1, 7, 42, 99]) {
			const before = listen([{ ms: 10_000, room: -34, wander: 3 }], 2000, seed);
			expect(before.state.phase).toBe("waiting");

			const { endedAt } = listen(
				[
					{ ms: 2000, room: -34, wander: 3 },
					{ ms: 5000, room: -34, wander: 3, voice: -16 },
					{ ms: 5000, room: -34, wander: 3 },
				],
				2000,
				seed,
			);
			expect(endedAt).toBeGreaterThan(8300);
			expect(endedAt).toBeLessThan(9700);
		}
	});

	test("a whisper is not cut off while it goes on", () => {
		for (const seed of [1, 7, 42, 99]) {
			const { endedAt, longestQuiet } = listen(
				[
					{ ms: 1000, room: -64 },
					{ ms: 12_000, room: -64, voice: -44 },
				],
				2000,
				seed,
			);
			expect(endedAt).toBeNull();
			expect(longestQuiet).toBeLessThan(1500);
		}
	});

	test("a voice that drops after a loud start is still followed", () => {
		const { endedAt } = listen([
			{ ms: 1000, room: -62 },
			{ ms: 1500, room: -62, voice: -12 },
			{ ms: 8000, room: -62, voice: -36 },
		]);
		expect(endedAt).toBeNull();
	});

	test("a short bang is not speech, before or after it", () => {
		const bang = { ms: 110, room: -8 };
		expect(listen([{ ms: 2000, room: -60 }, bang, { ms: 5000, room: -60 }]).state.phase).toBe("waiting");

		const { endedAt } = listen([
			{ ms: 1000, room: -60 },
			{ ms: 2500, room: -60, voice: -24 },
			{ ms: 1000, room: -60 },
			{ ms: 40, room: -20 },
			{ ms: 3000, room: -60 },
		]);
		expect(endedAt).toBeGreaterThan(5300);
		expect(endedAt).toBeLessThan(5900);
	});

	test("typing is not speech", () => {
		const keys = Array.from({ length: 30 }, () => [
			{ ms: 22, room: -30 },
			{ ms: 170, room: -60 },
		]).flat();
		expect(listen(keys).state.phase).toBe("waiting");
	});

	test("a fan that comes on with nobody speaking ends as nobody having spoken", () => {
		const { state, endedAt } = listen([
			{ ms: 2000, room: -62 },
			{ ms: 12_000, room: -38 },
		]);
		expect(endedAt).toBeNull();
		expect(state.phase).toBe("waiting");
	});

	test("noise that rises after the last word still lets it end", () => {
		const { endedAt } = listen([
			{ ms: 1000, room: -60 },
			{ ms: 3000, room: -60, voice: -18 },
			{ ms: 10_000, room: -42 },
		]);
		expect(endedAt).not.toBeNull();
	});

	test("speech without a break to the two-minute limit never ends", () => {
		const { endedAt, state } = listen([{ ms: 120_000, room: -55, voice: -24 }]);
		expect(endedAt).toBeNull();
		expect(state.phase).not.toBe("waiting");
	});
});
