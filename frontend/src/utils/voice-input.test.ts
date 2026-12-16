import { describe, expect, jest, test } from "bun:test";
import { TranscribeError, VOICE_MAX_MS, VoiceInput, type VoiceInputDeps } from "./voice-input";
import { VoiceRecorderError } from "./voice-recorder";

const loud = Float32Array.from({ length: 16000 }, (_, i) => 0.3 * Math.sin(i / 5));

function setup(overrides: Partial<VoiceInputDeps> = {}, samples = loud) {
	const seen = { stops: 0, texts: [] as string[], sent: 0, interrupt: () => {} };
	const voice = new VoiceInput({
		openRecorder: async (onInterrupted) => {
			seen.interrupt = onInterrupted;
			return {
				level: () => 0.1,
				stop: () => {
					seen.stops++;
					return { samples, sampleRate: 16000 };
				},
			};
		},
		transcribe: async () => {
			seen.sent++;
			return " こんにちは ";
		},
		onText: (text) => seen.texts.push(text),
		isHidden: () => false,
		...overrides,
	});
	return { voice, seen };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("VoiceInput", () => {
	test("records, transcribes and hands the words over once", async () => {
		const { voice, seen } = setup();
		await voice.start();
		expect(voice.getState().status).toBe("recording");
		await voice.finish();
		expect(seen.texts).toEqual(["こんにちは"]);
		expect(seen.stops).toBe(1);
		expect(voice.getState()).toEqual({ status: "idle", notice: null, canRetry: false });
	});

	test("silence is not sent", async () => {
		const { voice, seen } = setup({}, new Float32Array(16000));
		await voice.start();
		await voice.finish();
		expect(seen.sent).toBe(0);
		expect(voice.getState().notice).toBe("silent");
	});

	test("an empty transcript says nothing was heard", async () => {
		const { voice, seen } = setup({ transcribe: async () => "" });
		await voice.start();
		await voice.finish();
		expect(seen.texts).toEqual([]);
		expect(voice.getState().notice).toBe("silent");
	});

	test("a microphone granted after the person gave up is let go of", async () => {
		let grant = () => {};
		let stops = 0;
		const { voice } = setup({
			openRecorder: () =>
				new Promise((resolve) => {
					grant = () =>
						resolve({
							level: () => 0,
							stop: () => {
								stops++;
								return { samples: loud, sampleRate: 16000 };
							},
						});
				}),
		});
		const starting = voice.start();
		voice.cancel();
		grant();
		await starting;
		expect(stops).toBe(1);
		expect(voice.getState().status).toBe("idle");
	});

	test("a transcript that arrives after a cancel goes nowhere", async () => {
		let answer = (_: string) => {};
		let signal: AbortSignal | undefined;
		const { voice, seen } = setup({
			transcribe: (_, s) => {
				signal = s;
				return new Promise((resolve) => {
					answer = resolve;
				});
			},
		});
		await voice.start();
		const finishing = voice.finish();
		expect(voice.getState().status).toBe("transcribing");
		voice.cancel();
		expect(signal?.aborted).toBe(true);
		answer("遅い");
		await finishing;
		expect(seen.texts).toEqual([]);
		expect(voice.getState().status).toBe("idle");
	});

	test("a failure keeps the recording for one more try", async () => {
		let fail = true;
		const { voice, seen } = setup({
			transcribe: async () => {
				if (fail) throw new TranscribeError("not-configured");
				return "二度目";
			},
		});
		await voice.start();
		await voice.finish();
		expect(voice.getState()).toEqual({ status: "idle", notice: "not-configured", canRetry: true });
		fail = false;
		await voice.retry();
		expect(seen.texts).toEqual(["二度目"]);
		expect(seen.stops).toBe(1);
	});

	test("says why the microphone did not open", async () => {
		const { voice } = setup({
			openRecorder: async () => {
				throw new VoiceRecorderError("denied");
			},
		});
		await voice.start();
		expect(voice.getState()).toEqual({ status: "idle", notice: "denied", canRetry: false });
	});

	test("the system taking the microphone back transcribes what there is", async () => {
		const { voice, seen } = setup();
		await voice.start();
		seen.interrupt();
		await settle();
		expect(seen.stops).toBe(1);
		expect(seen.texts).toEqual(["こんにちは"]);
	});

	test("a recording ends by itself at the limit", async () => {
		jest.useFakeTimers();
		try {
			const { voice, seen } = setup();
			await voice.start();
			jest.advanceTimersByTime(VOICE_MAX_MS - 1);
			expect(seen.stops).toBe(0);
			jest.advanceTimersByTime(1);
			expect(seen.stops).toBe(1);
		} finally {
			jest.useRealTimers();
		}
	});
});
