import { VOICE_SAMPLE_RATE, encodeWav, isSilent, resample } from "./voice-audio";
import { SPEECH_NOT_STARTED, type SpeechEndState, type SpeechPhase, hasEnded, hear } from "./speech-end";
import { type Recording, type VoiceFailure, type VoiceRecorder, VoiceRecorderError } from "./voice-recorder";

/** How long one recording may run before it is transcribed as it stands. */
export const VOICE_MAX_MS = 120_000;

/** How long a recording that ends by itself waits for the first word. */
export const VOICE_NO_SPEECH_MS = 15_000;

export type VoiceStatus = "idle" | "starting" | "recording" | "transcribing";

/** Why nothing was written: the microphone's own reasons, and the server's. */
export type VoiceNotice = VoiceFailure | "silent" | "not-configured" | "transcribe-failed";

export interface VoiceState {
	status: VoiceStatus;
	notice: VoiceNotice | null;
	/** The last recording is still held and can be sent again. */
	canRetry: boolean;
}

export class TranscribeError extends Error {
	constructor(readonly notice: "not-configured" | "transcribe-failed") {
		super(notice);
	}
}

export interface VoiceInputDeps {
	openRecorder: (
		onInterrupted: () => void,
		onLevel: (level: number, ms: number) => void,
	) => Promise<VoiceRecorder>;
	transcribe: (wav: Uint8Array<ArrayBuffer>, signal: AbortSignal) => Promise<string>;
	/** `handsFree` when the person stopped talking and has touched nothing since. */
	onText: (text: string, handsFree: boolean) => void;
	/** The page is not on screen, so a microphone must not be left open. */
	isHidden: () => boolean;
}

/** What a recording that ends by itself is waiting for. */
export interface VoiceEnding {
	phase: SpeechPhase;
	quietMs: number;
	silenceMs: number;
}

const IDLE: VoiceState = { status: "idle", notice: null, canRetry: false };

const wavOf = (recording: Recording) =>
	encodeWav(
		resample(recording.samples, recording.sampleRate, VOICE_SAMPLE_RATE),
		VOICE_SAMPLE_RATE,
	);

/**
 * One dictation at a time: open the microphone, record, transcribe, hand over
 * the words. Plain state rather than a hook, so the paths that matter - the
 * microphone let go of on every way out, and an answer that arrives after it
 * was cancelled going nowhere - are tested without a browser.
 */
export class VoiceInput {
	private state: VoiceState = IDLE;
	private listeners = new Set<() => void>();
	private recorder: VoiceRecorder | null = null;
	private limit: ReturnType<typeof setTimeout> | null = null;
	private startedAt = 0;
	/** Replaced by each new step; work holding an older one has been cancelled. */
	private run = new AbortController();
	/** Kept only while a failed transcription can be sent again. */
	private held: Uint8Array<ArrayBuffer> | null = null;
	/** The silence that ends this recording; null while the person ends it. */
	private silenceMs: number | null = null;
	private heard: SpeechEndState = SPEECH_NOT_STARTED;

	constructor(private deps: VoiceInputDeps) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	getState = (): VoiceState => this.state;

	level = (): number => this.recorder?.level() ?? 0;

	elapsedMs = (): number => (this.recorder ? Date.now() - this.startedAt : 0);

	ending = (): VoiceEnding | null =>
		this.recorder && this.silenceMs !== null
			? { phase: this.heard.phase, quietMs: this.heard.quietMs, silenceMs: this.silenceMs }
			: null;

	/** Record until `finish`, or with `silenceMs` until that long after the last word. */
	start = async (silenceMs: number | null = null): Promise<void> => {
		if (this.state.status !== "idle") return;
		const run = this.begin();
		this.held = null;
		this.silenceMs = silenceMs;
		this.heard = SPEECH_NOT_STARTED;
		this.set({ status: "starting", notice: null, canRetry: false });
		try {
			const recorder = await this.deps.openRecorder(
				() => {
					if (!run.signal.aborted) void this.finish();
				},
				(level, ms) => {
					if (!run.signal.aborted) this.listen(level, ms);
				},
			);
			// The permission prompt can be answered long after the person gave up.
			if (run.signal.aborted || this.deps.isHidden()) {
				recorder.stop();
				if (!run.signal.aborted) this.set(IDLE);
				return;
			}
			this.recorder = recorder;
			this.startedAt = Date.now();
			this.limit = setTimeout(() => void this.finish(), VOICE_MAX_MS);
			this.set({ status: "recording", notice: null, canRetry: false });
		} catch (err) {
			if (run.signal.aborted) return;
			this.set({
				status: "idle",
				notice: err instanceof VoiceRecorderError ? err.reason : "failed",
				canRetry: false,
			});
		}
	};

	/** The person is doing something themselves, so nothing more happens on its own. */
	takeOver = (): void => {
		this.silenceMs = null;
	};

	/** Stop recording and transcribe what was said. */
	finish = (): Promise<void> => {
		this.takeOver();
		return this.stopAndSend();
	};

	private listen(level: number, ms: number): void {
		if (this.state.status !== "recording" || this.silenceMs === null) return;
		this.heard = hear(this.heard, level, ms);
		if (hasEnded(this.heard, this.silenceMs)) void this.stopAndSend();
		else if (this.heard.phase === "waiting" && this.heard.waitedMs >= VOICE_NO_SPEECH_MS) {
			this.giveUp();
		}
	}

	/**
	 * Nobody was heard. Not transcribed, because an engine given a silent room
	 * writes a sentence of its own; kept to be sent on request, because a voice
	 * too quiet for this to notice may still be in it.
	 */
	private giveUp(): void {
		this.takeOver();
		const recording = this.releaseRecorder();
		const empty = !recording || isSilent(recording.samples, recording.sampleRate);
		this.held = empty ? null : wavOf(recording);
		this.set({ status: "idle", notice: "silent", canRetry: !empty });
	}

	private async stopAndSend(): Promise<void> {
		if (this.state.status !== "recording") return;
		const recording = this.releaseRecorder();
		if (!recording || isSilent(recording.samples, recording.sampleRate)) {
			this.set({ status: "idle", notice: "silent", canRetry: false });
			return;
		}
		await this.send(wavOf(recording));
	}

	/** Send the recording whose transcription failed once more. */
	retry = async (): Promise<void> => {
		if (this.state.status !== "idle" || !this.held) return;
		await this.send(this.held);
	};

	/** Throw away whatever is under way, and any message left behind. */
	cancel = (): void => {
		this.run.abort();
		this.releaseRecorder();
		this.held = null;
		this.set(IDLE);
	};

	/**
	 * The page went out of sight. The microphone goes, and what was said so far
	 * is transcribed rather than lost: from here it only ever lands in the draft.
	 */
	leave = (): void => {
		void this.finish();
	};

	private begin(): AbortController {
		this.run.abort();
		this.run = new AbortController();
		return this.run;
	}

	private async send(wav: Uint8Array<ArrayBuffer>): Promise<void> {
		const run = this.begin();
		this.held = wav;
		this.set({ status: "transcribing", notice: null, canRetry: false });
		try {
			const text = (await this.deps.transcribe(wav, run.signal)).trim();
			if (run.signal.aborted) return;
			this.held = null;
			this.set({ status: "idle", notice: text ? null : "silent", canRetry: false });
			const handsFree = this.silenceMs !== null;
			this.takeOver();
			if (text) this.deps.onText(text, handsFree);
		} catch (err) {
			if (run.signal.aborted) return;
			// Sent again by a tap, it is the person's to send.
			this.takeOver();
			this.set({
				status: "idle",
				notice: err instanceof TranscribeError ? err.notice : "transcribe-failed",
				canRetry: true,
			});
		}
	}

	private releaseRecorder() {
		if (this.limit) clearTimeout(this.limit);
		this.limit = null;
		const recording = this.recorder?.stop() ?? null;
		this.recorder = null;
		return recording;
	}

	private set(state: VoiceState): void {
		this.state = state;
		for (const listener of this.listeners) listener();
	}
}
