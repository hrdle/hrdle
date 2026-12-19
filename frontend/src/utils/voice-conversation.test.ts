import { describe, expect, jest, test } from "bun:test";
import {
	TranscribeError,
	VOICE_MAX_MS,
	VOICE_RETRY_AFTER_MS,
	VoiceInput,
	type VoiceInputDeps,
} from "./voice-input";

const RATE = 8000;
const STEP_MS = 50;

type Sound = "room" | "voice" | "chime";
const SOUNDS: Record<Sound, (t: number) => number> = {
	room: () => 0.001 * (Math.random() * 2 - 1),
	// With the gaps speech has, without which it would be a machine humming.
	voice: (t) => (t % 0.6 > 0.5 ? 0.001 : 1) * [1, 2, 3].reduce((sum, n) => sum + (0.2 / n) * Math.sin(2 * Math.PI * 150 * n * t), 0),
	chime: (t) => 0.2 * Math.sin(2 * Math.PI * 1000 * t),
};

/** A microphone that keeps what it hears the way the real one does. */
function setup(overrides: Partial<VoiceInputDeps> = {}) {
	const mic = {
		opened: 0,
		open: false,
		chunks: [] as Float32Array[],
		interrupt: () => {},
		onLevel: (_level: number, _ms: number) => {},
	};
	const sent: number[] = [];
	const texts: string[] = [];
	const voice = new VoiceInput({
		openRecorder: async (onInterrupted, onLevel) => {
			mic.opened++;
			mic.open = true;
			mic.chunks = [];
			mic.interrupt = onInterrupted;
			mic.onLevel = onLevel;
			const heard = () => ({
				samples: Float32Array.from(mic.chunks.flatMap((c) => [...c])),
				sampleRate: RATE,
			});
			return {
				level: () => 0,
				heard,
				keep: (ms) => {
					const n = ms / STEP_MS;
					mic.chunks = n > 0 ? mic.chunks.slice(-n) : [];
				},
				stop: () => {
					mic.open = false;
					return heard();
				},
			};
		},
		transcribe: async (wav) => {
			sent.push((wav.length - 44) / 2 / 16000);
			return `発話${sent.length}`;
		},
		onText: (text, handsFree) => {
			texts.push(`${text}${handsFree ? "" : " (draft)"}`);
		},
		isHidden: () => false,
		...overrides,
	});
	const hear = (sound: Sound, ms: number) => {
		for (let at = 0; at < ms && mic.open; at += STEP_MS) {
			const samples = Float32Array.from({ length: (RATE * STEP_MS) / 1000 }, (_, i) =>
				SOUNDS[sound](at / 1000 + i / RATE),
			);
			mic.chunks.push(samples);
			mic.onLevel(Math.sqrt(samples.reduce((s, x) => s + x * x, 0) / samples.length), STEP_MS);
		}
	};
	const say = async (ms = 1000) => {
		hear("room", 500);
		hear("voice", ms);
		hear("room", 2300);
		await settle();
	};
	return { voice, mic, sent, texts, hear, say };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a conversation", () => {
	test("goes back to listening on the same microphone, once the words have gone", async () => {
		const { voice, mic, texts, say, hear } = setup();
		await voice.start(2000, true);
		for (let turn = 1; turn <= 3; turn++) {
			expect(voice.ending()?.phase).toBe("waiting");
			await say();
			expect(texts).toHaveLength(turn);
			expect(voice.getState()).toEqual({
				status: "holding",
				notice: null,
				canRetry: false,
				continuous: true,
			});
			// Said while the last words were on their way: nobody was listening.
			hear("voice", 800);
			hear("room", 3000);
			voice.resume();
			expect(voice.getState().status).toBe("recording");
		}
		expect(texts).toEqual(["発話1", "発話2", "発話3"]);
		expect(mic.opened).toBe(1);
		expect(mic.open).toBe(true);
	});

	test("waits without an end and without keeping what it hears, and loses no first sound", async () => {
		const { voice, mic, sent, say, hear } = setup();
		await voice.start(2000, true);
		hear("room", 10 * 60_000);
		expect(voice.getState().status).toBe("recording");
		expect(mic.chunks.length * STEP_MS).toBeLessThanOrEqual(4000);
		await say(1000);
		// The word, the silence that ended it, and up to a second before it.
		expect(sent[0]).toBeGreaterThan(3);
		expect(sent[0]).toBeLessThan(4.1);
	});

	test("what was said before does not come with what is said next", async () => {
		const { voice, sent, say } = setup();
		await voice.start(2000, true);
		await say(10_000);
		voice.resume();
		await say(500);
		expect(sent[0]).toBeGreaterThan(12);
		expect(sent[1]).toBeLessThan(3.6);
	});

	test("a chime is not a word: nothing is transcribed and it goes on listening", async () => {
		const { voice, sent, texts, hear, say } = setup();
		await voice.start(2000, true);
		hear("room", 1000);
		hear("chime", 600);
		hear("room", 2500);
		await settle();
		expect(sent).toEqual([]);
		expect(voice.getState()).toMatchObject({ status: "recording", notice: "not-voice" });
		hear("room", 500);
		hear("voice", 300);
		expect(voice.getState().notice).toBeNull();
		await say();
		expect(texts).toHaveLength(1);
	});

	test("one dictation says a chime was not a word too, and forgets it once someone speaks", async () => {
		const { voice, sent, texts, hear } = setup();
		await voice.start(2000);
		hear("room", 1000);
		hear("chime", 600);
		hear("room", 2500);
		await settle();
		expect(sent).toEqual([]);
		expect(voice.getState()).toEqual({ status: "recording", notice: "not-voice", canRetry: false });
		hear("voice", 300);
		expect(voice.getState().notice).toBeNull();
		hear("voice", 700);
		hear("room", 2300);
		await settle();
		expect(texts).toEqual(["発話1"]);
	});

	test("an empty transcript goes back to listening", async () => {
		const { voice, texts, say } = setup({ transcribe: async () => " " });
		await voice.start(2000, true);
		for (let i = 0; i < 5; i++) await say();
		expect(texts).toEqual([]);
		expect(voice.getState().status).toBe("recording");
	});

	test("one failure is tried again by itself; one that lasts ends it and keeps the words", async () => {
		jest.useFakeTimers();
		// Promises only: a zero timer would wait for the fake clock.
		const flush = async () => {
			for (let i = 0; i < 20; i++) await Promise.resolve();
		};
		try {
			let failures = 1;
			const { voice, mic, texts, hear } = setup({
				transcribe: async () => {
					if (failures-- > 0) throw new TranscribeError("transcribe-failed");
					return "届いた";
				},
			});
			const speak = async () => {
				hear("room", 500);
				hear("voice", 1000);
				hear("room", 2300);
				await flush();
			};
			await voice.start(2000, true);
			await speak();
			expect(voice.getState().status).toBe("transcribing");
			jest.advanceTimersByTime(VOICE_RETRY_AFTER_MS[0]);
			await flush();
			expect(texts).toEqual(["届いた"]);

			failures = 10;
			voice.resume();
			await speak();
			for (const ms of VOICE_RETRY_AFTER_MS) {
				expect(voice.getState().status).toBe("transcribing");
				jest.advanceTimersByTime(ms);
				await flush();
			}
			expect(voice.getState()).toEqual({
				status: "idle",
				notice: "transcribe-failed",
				canRetry: true,
			});
			expect(mic.open).toBe(false);
		} finally {
			jest.useRealTimers();
		}
	});

	test("ended while waiting, it writes nothing down and lets go of the microphone", async () => {
		const ways = {
			stop: [(s) => void s.voice.finish(), null],
			hidden: [(s) => s.voice.leave(), "ended-hidden"],
			pane: [(s) => s.voice.leavePane(), "ended-pane"],
			taken: [(s) => s.mic.interrupt(), "ended-mic"],
			touch: [(s) => s.voice.takeOver(), "ended-touch"],
		} satisfies Record<string, [(s: ReturnType<typeof setup>) => void, string | null]>;
		for (const [way, notice] of Object.values(ways)) {
			const s = setup();
			await s.voice.start(2000, true);
			await s.say();
			s.voice.resume();
			s.hear("room", 1000);
			way(s);
			expect(s.mic.open).toBe(false);
			expect(s.voice.getState()).toEqual({ status: "idle", notice, canRetry: false } as never);
			s.voice.resume();
			await settle();
			expect(s.voice.getState().status).toBe("idle");
			expect(s.mic.opened).toBe(1);
			expect(s.texts).toEqual(["発話1"]);
		}
	});

	test("ended in the middle of a sentence, what was said is kept as a draft", async () => {
		for (const way of [
			(s: ReturnType<typeof setup>) => void s.voice.finish(),
			(s: ReturnType<typeof setup>) => s.voice.leave(),
			(s: ReturnType<typeof setup>) => s.mic.interrupt(),
		]) {
			const s = setup();
			await s.voice.start(2000, true);
			s.hear("room", 500);
			s.hear("voice", 1000);
			way(s);
			await settle();
			expect(s.texts).toEqual(["発話1 (draft)"]);
			expect(s.voice.getState().status).toBe("idle");
			expect(s.mic.open).toBe(false);
		}
	});

	test("a touch while it is written down or held ends it at once", async () => {
		const { voice, mic, texts, hear, say } = setup();
		await voice.start(2000, true);
		hear("room", 500);
		hear("voice", 1000);
		hear("room", 2300);
		expect(voice.getState().status).toBe("transcribing");
		voice.takeOver();
		expect(mic.open).toBe(false);
		await settle();
		expect(texts).toEqual(["発話1 (draft)"]);
		expect(voice.getState()).toEqual({ status: "idle", notice: "ended-touch", canRetry: false });

		await voice.start(2000, true);
		await say();
		expect(voice.getState().status).toBe("holding");
		voice.takeOver();
		expect(mic.open).toBe(false);
		voice.resume();
		expect(voice.getState().status).toBe("idle");
	});

	test("two minutes are counted from the first word, and end it unsent", async () => {
		jest.useFakeTimers();
		const { voice, mic, texts, hear } = setup();
		try {
			await voice.start(2000, true);
			hear("room", 1000);
			jest.advanceTimersByTime(VOICE_MAX_MS * 10);
			expect(mic.open).toBe(true);
			hear("voice", 1000);
			jest.advanceTimersByTime(VOICE_MAX_MS - 1);
			expect(mic.open).toBe(true);
			jest.advanceTimersByTime(1);
			expect(mic.open).toBe(false);
		} finally {
			jest.useRealTimers();
		}
		await settle();
		expect(texts).toEqual(["発話1 (draft)"]);
		expect(voice.getState().notice).toBe("ended-limit");
	});
});
