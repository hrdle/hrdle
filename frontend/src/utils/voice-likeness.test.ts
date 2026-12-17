import { describe, expect, test } from "bun:test";
import { soundsSpoken } from "./voice-likeness";

const RATE = 48000;

/** `ms` of sound between two seconds of a quiet room. */
function clip(ms: number, sound: (t: number) => number): Float32Array {
	const before = RATE;
	const length = (RATE * ms) / 1000;
	return Float32Array.from({ length: before * 2 + length }, (_, i) => {
		const t = (i - before) / RATE;
		const room = 0.0005 * (Math.random() * 2 - 1);
		return room + (i >= before && i < before + length ? sound(t) : 0);
	});
}

const tone = (hz: number, t: number) => Math.sin(2 * Math.PI * hz * t);
/** A vowel: a pitch, gliding as a voice does, and its overtones. */
const vowel = (hz: number) => (t: number) => {
	const phase = hz * t + 20 * t * t;
	return [1, 2, 3, 4, 5].reduce((sum, n) => sum + (0.15 / n) * tone(n, phase), 0);
};
const noise = () => Math.random() * 2 - 1;

describe("soundsSpoken", () => {
	test("a voice, low or high, down to one short word", () => {
		for (const hz of [90, 150, 250, 380]) {
			expect(soundsSpoken(clip(200, vowel(hz)), RATE)).toBe(true);
		}
	});

	test("a voice as quiet as the room allows", () => {
		expect(soundsSpoken(clip(400, (t) => 0.05 * vowel(150)(t)), RATE)).toBe(true);
	});

	test("a whisper, which has no pitch, by how long it lasts", () => {
		const whisper = (t: number) => 0.05 * noise() * (0.6 + 0.4 * tone(4, t));
		expect(soundsSpoken(clip(1500, whisper), RATE)).toBe(true);
	});

	test("not the chime of a notification", () => {
		for (const notes of [[880, 1175], [523, 659, 784], [1000, 2000, 1000]]) {
			const chime = clip(notes.length * 400, (t) => {
				const note = Math.min(notes.length - 1, Math.floor(t / 0.4));
				return 0.3 * tone(notes[note], t) * Math.exp(-(t - note * 0.4) / 0.3);
			});
			expect(soundsSpoken(chime, RATE)).toBe(false);
		}
	});

	test("not a door, nor a cough", () => {
		expect(soundsSpoken(clip(500, (t) => 0.8 * noise() * Math.exp(-t / 0.12)), RATE)).toBe(false);
		expect(soundsSpoken(clip(350, (t) => 0.5 * noise() * Math.exp(-t / 0.1)), RATE)).toBe(false);
	});

	test("not a thud, which is all low end", () => {
		for (let i = 0; i < 20; i++) {
			let wave = 0;
			const thud = clip(400, (t) => {
				wave = (wave + 0.06 * noise()) / 1.004;
				return 0.8 * wave * Math.exp(-t / 0.15);
			});
			expect(soundsSpoken(thud, RATE)).toBe(false);
		}
	});

	test("not the room itself, however loud, nor a noise suppressor settling into it", () => {
		const fan = Float32Array.from({ length: RATE * 3 }, () => 0.05 * noise());
		expect(soundsSpoken(fan, RATE)).toBe(false);
		const settling = fan.map((v, i) => (i < RATE * 0.4 ? v : v * 0.1));
		expect(soundsSpoken(settling, RATE)).toBe(false);
	});

	test("not silence, nor nothing at all", () => {
		expect(soundsSpoken(clip(0, () => 0), RATE)).toBe(false);
		expect(soundsSpoken(new Float32Array(RATE), RATE)).toBe(false);
		expect(soundsSpoken(new Float32Array(0), RATE)).toBe(false);
	});
});
