import { describe, expect, jest, test } from "bun:test";
import { TranscribeError, VOICE_MAX_MS, VOICE_NO_SPEECH_MS, VoiceInput, type VoiceInputDeps } from "./voice-input";
import { VoiceRecorderError } from "./voice-recorder";

/** At the pitch of a voice, with the overtones that make it one, and then silence. */
const loud = Float32Array.from({ length: 24000 }, (_, i) =>
	i > 8000
		? 0
		: [1, 2, 3, 4].reduce((sum, n) => sum + (0.2 / n) * Math.sin((2 * Math.PI * 150 * n * i) / 16000), 0),
);

function setup(overrides: Partial<VoiceInputDeps> = {}, samples = loud) {
	const seen = { stops: 0, texts: [] as string[], sent: 0, handsFree: [] as boolean[], interrupt: () => {}, hear: (_level: number, _ms: number) => {} };
	const voice = new VoiceInput({
		openRecorder: async (onInterrupted, onLevel) => {
			seen.interrupt = onInterrupted;
			seen.hear = (level, ms) => {
				for (let at = 0; at < ms; at += 50) onLevel(level, 50);
			};
			return {
				level: () => 0.1,
				heard: () => ({ samples, sampleRate: 16000 }),
				keep: () => {},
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
		onText: (text, handsFree) => {
			seen.texts.push(text);
			seen.handsFree.push(handsFree);
		},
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
							heard: () => ({ samples: loud, sampleRate: 16000 }),
							keep: () => {},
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

const ROOM = 0.001;
const VOICE = 0.1;

describe("VoiceInput ending by itself", () => {
	const speak = (seen: { hear: (level: number, ms: number) => void }) => {
		seen.hear(ROOM, 500);
		seen.hear(VOICE, 1000);
	};

	test("stops after the silence asked for and says no hand was laid on it", async () => {
		const { voice, seen } = setup();
		await voice.start(2000);
		speak(seen);
		seen.hear(ROOM, 1900);
		expect(voice.getState().status).toBe("recording");
		expect(voice.ending()).toEqual({ phase: "quiet", quietMs: 1900, silenceMs: 2000 });
		seen.hear(ROOM, 400);
		expect(seen.stops).toBe(1);
		await settle();
		expect(seen.texts).toEqual(["こんにちは"]);
		expect(seen.handsFree).toEqual([true]);
	});

	test("without a silence to wait for, nothing ends it", async () => {
		const { voice, seen } = setup();
		await voice.start();
		speak(seen);
		seen.hear(ROOM, 30_000);
		expect(voice.ending()).toBeNull();
		expect(voice.getState().status).toBe("recording");
		await voice.finish();
		expect(seen.handsFree).toEqual([false]);
	});

	test("stopped by hand, taken over, left, or interrupted: written down, not hands-free", async () => {
		const ways: Array<(s: ReturnType<typeof setup>) => void> = [
			({ voice }) => void voice.finish(),
			({ voice, seen }) => {
				voice.takeOver();
				seen.hear(ROOM, 5000);
				expect(voice.getState().status).toBe("recording");
				void voice.finish();
			},
			({ voice }) => voice.leave(),
			({ seen }) => seen.interrupt(),
		];
		for (const way of ways) {
			const s = setup();
			await s.voice.start(2000);
			speak(s.seen);
			way(s);
			await settle();
			expect(s.seen.texts).toEqual(["こんにちは"]);
			expect(s.seen.handsFree).toEqual([false]);
		}
	});

	test("a touch, or the page going away, while it is written down still counts", async () => {
		for (const way of ["takeOver", "leave"] as const) {
			const { voice, seen } = setup();
			await voice.start(2000);
			speak(seen);
			seen.hear(ROOM, 2500);
			expect(voice.getState().status).toBe("transcribing");
			voice[way]();
			await settle();
			expect(seen.texts).toEqual(["こんにちは"]);
			expect(seen.handsFree).toEqual([false]);
		}
	});

	test("the two-minute limit cuts a sentence short, so it is not hands-free", async () => {
		jest.useFakeTimers();
		const { voice, seen } = setup();
		try {
			await voice.start(2000);
			speak(seen);
			jest.advanceTimersByTime(VOICE_MAX_MS);
			expect(seen.stops).toBe(1);
		} finally {
			jest.useRealTimers();
		}
		await settle();
		expect(seen.handsFree).toEqual([false]);
	});

	test("nobody speaking lets go of the microphone and transcribes nothing", async () => {
		const { voice, seen } = setup({}, new Float32Array(16000));
		await voice.start(2000);
		seen.hear(ROOM, VOICE_NO_SPEECH_MS + 100);
		await settle();
		expect(seen.stops).toBe(1);
		expect(seen.sent).toBe(0);
		expect(voice.getState()).toEqual({ status: "idle", notice: "silent", canRetry: false });
	});

	test("a voice too quiet to notice can still be written down on request", async () => {
		const { voice, seen } = setup();
		await voice.start(2000);
		seen.hear(ROOM, VOICE_NO_SPEECH_MS + 100);
		await settle();
		expect(seen.sent).toBe(0);
		expect(voice.getState()).toEqual({ status: "idle", notice: "silent", canRetry: true });
		await voice.retry();
		expect(seen.texts).toEqual(["こんにちは"]);
		expect(seen.handsFree).toEqual([false]);
	});

	test("an empty transcript and a failed one hand nothing over", async () => {
		for (const transcribe of [
			async () => " ",
			async () => {
				throw new TranscribeError("transcribe-failed");
			},
		]) {
			const { voice, seen } = setup({ transcribe });
			await voice.start(2000);
			speak(seen);
			seen.hear(ROOM, 2500);
			await settle();
			expect(seen.stops).toBe(1);
			expect(seen.texts).toEqual([]);
			expect(voice.getState().status).toBe("idle");
		}
	});

	test("a failed transcription sent again by a tap is not hands-free", async () => {
		let fail = true;
		const { voice, seen } = setup({
			transcribe: async () => {
				if (fail) throw new TranscribeError("transcribe-failed");
				return "二度目";
			},
		});
		await voice.start(2000);
		speak(seen);
		seen.hear(ROOM, 2500);
		await settle();
		fail = false;
		await voice.retry();
		expect(seen.texts).toEqual(["二度目"]);
		expect(seen.handsFree).toEqual([false]);
	});

	test("a cancelled recording is over, whatever its microphone still sends", async () => {
		const { voice, seen } = setup();
		await voice.start(2000);
		speak(seen);
		voice.cancel();
		seen.hear(ROOM, 5000);
		await settle();
		expect(seen.sent).toBe(0);
		expect(voice.getState().status).toBe("idle");
	});
});
