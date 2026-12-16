import { describe, expect, test } from "bun:test";
import { encodeWav, insertSpoken, isSilent, resample, rms } from "./voice-audio";

const tone = (hz: number, rate: number, seconds: number, gain = 0.5) =>
	Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) =>
		gain * Math.sin((2 * Math.PI * hz * i) / rate),
	);

/** The middle of a signal, away from the edges the filter runs off. */
const middle = (s: Float32Array) => s.subarray(Math.round(s.length / 4), Math.round((s.length * 3) / 4));

describe("resample", () => {
	for (const rate of [48000, 44100, 24000, 8000]) {
		test(`keeps a voice-band tone from ${rate} Hz`, () => {
			const out = resample(tone(1000, rate, 0.5), rate, 16000);
			const want = tone(1000, 16000, 0.5);
			expect(Math.abs(out.length - want.length)).toBeLessThanOrEqual(1);
			const error = middle(out).map((s, i) => s - middle(want)[i]);
			expect(rms(error)).toBeLessThan(0.01);
		});
	}

	test("does not fold what is above the new band back into it", () => {
		const out = resample(tone(11000, 48000, 0.5), 48000, 16000);
		expect(rms(middle(out))).toBeLessThan(0.01);
	});
});

describe("isSilent", () => {
	test("a muted microphone and a double tap are silent, quiet speech is not", () => {
		expect(isSilent(new Float32Array(48000), 48000)).toBe(true);
		expect(isSilent(tone(300, 48000, 0.1), 48000)).toBe(true);
		const quiet = new Float32Array(48000 * 2);
		quiet.set(tone(300, 48000, 0.3, 0.01), 48000);
		expect(isSilent(quiet, 48000)).toBe(false);
	});
});

test("encodeWav writes a 16-bit mono header and clamps", () => {
	const wav = encodeWav(Float32Array.from([0, 2, -2]), 16000);
	const view = new DataView(wav.buffer);
	expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");
	expect(view.getUint32(24, true)).toBe(16000);
	expect(view.getUint32(40, true)).toBe(6);
	expect([0, 1, 2].map((i) => view.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768]);
});

describe("insertSpoken", () => {
	test("goes in at the caret and leaves the rest of the draft", () => {
		expect(insertSpoken("まず。次に", 3, "確認して")).toEqual({ text: "まず。確認して次に", caret: 7 });
		expect(insertSpoken("", 0, " やって ")).toEqual({ text: "やって", caret: 3 });
	});

	test("separates Latin words and not Japanese ones", () => {
		expect(insertSpoken("fix the", 7, "login bug").text).toBe("fix the login bug");
		expect(insertSpoken("fixbug", 3, "the").text).toBe("fix the bug");
		expect(insertSpoken("Rex", 3, "を更新").text).toBe("Rexを更新");
	});

	test("a caret past the end, left from a longer draft, goes to the end", () => {
		expect(insertSpoken("短い", 40, "文")).toEqual({ text: "短い文", caret: 3 });
	});
});
