import { VOICE_SAMPLE_RATE, encodeWav, isSilent, resample } from "./voice-audio";
import { soundsSpoken } from "./voice-likeness";
import { ROOM_MS, SPEECH_NOT_STARTED, type SpeechEndState, type SpeechPhase, hasEnded, hear } from "./speech-end";
import { type Recording, type VoiceFailure, type VoiceRecorder, VoiceRecorderError } from "./voice-recorder";

/** How long one recording may run before it is transcribed as it stands. */
export const VOICE_MAX_MS = 120_000;

/** How long a recording that ends by itself waits for the first word. */
export const VOICE_NO_SPEECH_MS = 15_000;

/** Kept while nobody speaks, for a first word only recognized once it is over. */
const WAITING_KEEP_MS = ROOM_MS;

/** How much of what came before the voice is kept with it, so its first sound is whole. */
const LEAD_MS = 1000;

/** A conversation tries the same words again after these, and then gives up. */
export const VOICE_RETRY_AFTER_MS = [1000, 3000];

/**
 * `holding` is a conversation whose last words are on their way: the
 * microphone stays open, and what it hears is thrown away.
 */
export type VoiceStatus = "idle" | "starting" | "recording" | "transcribing" | "holding";

/** Why a conversation ended, where the person did not press stop. */
export type VoiceEnded = "ended-touch" | "ended-hidden" | "ended-pane" | "ended-mic" | "ended-limit";

/**
 * Why nothing was written: the microphone's own reasons, and the server's.
 * Or why it was written and not sent.
 */
export type VoiceNotice =
	| VoiceFailure
	| VoiceEnded
	| "silent"
	| "not-voice"
	| "not-sent"
	| "not-configured"
	| "transcribe-failed";

export interface VoiceState {
	status: VoiceStatus;
	notice: VoiceNotice | null;
	/** The last recording is still held and can be sent again. */
	canRetry: boolean;
	/** Goes back to listening by itself once the words have gone. */
	continuous?: true;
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
 *
 * A conversation is the same thing over and over on one open microphone. It
 * has no end of its own: everything that ends it is somebody doing something.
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
	private continuous = false;
	/** What to say beside words that will not be sent by themselves after all. */
	private note: VoiceNotice | null = null;

	constructor(private deps: VoiceInputDeps) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	getState = (): VoiceState => this.state;

	level = (): number => this.recorder?.level() ?? 0;

	elapsedMs = (): number =>
		this.recorder && !this.waiting() ? Date.now() - this.startedAt : 0;

	ending = (): VoiceEnding | null =>
		this.recorder && this.silenceMs !== null
			? { phase: this.heard.phase, quietMs: this.heard.quietMs, silenceMs: this.silenceMs }
			: null;

	/** Left alone, what is being said or written down goes out by itself. */
	sendsItself = (): boolean => this.silenceMs !== null;

	/**
	 * Record until `finish`, or with `silenceMs` until that long after the last
	 * word. `continuous` then waits for `resume` and does it again.
	 */
	start = async (silenceMs: number | null = null, continuous = false): Promise<void> => {
		if (this.state.status !== "idle") return;
		const run = this.begin();
		this.held = null;
		this.note = null;
		this.silenceMs = silenceMs;
		this.continuous = continuous && silenceMs !== null;
		this.heard = SPEECH_NOT_STARTED;
		this.set("starting");
		let opened: VoiceRecorder | null = null;
		// Not the run, which each utterance replaces while the microphone stays.
		const isOurs = () => opened !== null && this.recorder === opened;
		try {
			const recorder = await this.deps.openRecorder(
				() => {
					if (isOurs()) this.finish("ended-mic");
				},
				(level, ms) => {
					if (isOurs()) this.listen(level, ms);
				},
			);
			// The permission prompt can be answered long after the person gave up.
			if (run.signal.aborted || this.deps.isHidden()) {
				recorder.stop();
				if (!run.signal.aborted) this.end(null);
				return;
			}
			opened = recorder;
			this.recorder = recorder;
			if (!this.continuous) this.startLimit();
			this.set("recording");
		} catch (err) {
			if (run.signal.aborted) return;
			this.end(err instanceof VoiceRecorderError ? err.reason : "failed");
		}
	};

	/**
	 * The person is doing something themselves, so nothing more happens on its
	 * own: what is being said is still written down, and not sent.
	 */
	takeOver = (why: VoiceEnded | null = "ended-touch"): void => {
		if (this.silenceMs === null) return;
		const { status } = this.state;
		const wasWaiting = this.waiting();
		this.silenceMs = null;
		if (!this.continuous) {
			this.note = "not-sent";
			this.set(status);
			return;
		}
		this.continuous = false;
		this.note = why ?? "not-sent";
		if (status === "holding" || (status === "recording" && wasWaiting)) {
			this.releaseRecorder();
			this.end(why);
			return;
		}
		if (status === "transcribing") this.releaseRecorder();
		this.set(status);
	};

	/** Stop listening, and transcribe what was being said. */
	finish = (why: VoiceEnded | null = null): Promise<void> => {
		this.takeOver(why);
		return this.stopAndSend();
	};

	/** The words have gone: listen for the next, and for nothing heard until now. */
	resume = (): void => {
		if (this.state.status === "holding") this.listenAgain(null);
	};

	private waiting(): boolean {
		return this.continuous && this.heard.phase === "waiting";
	}

	private listen(level: number, ms: number): void {
		if (this.state.status !== "recording") {
			// Said while the last words were being written down or sent.
			this.recorder?.keep(0);
			return;
		}
		if (this.silenceMs === null) return;
		const before = this.heard.phase;
		this.heard = hear(this.heard, level, ms);
		if (this.continuous) this.followUtterance(before);
		// Speech again: what was said about the last sound no longer holds.
		if (before === "waiting" && this.heard.phase !== "waiting" && this.state.notice) {
			this.set("recording");
		}
		if (hasEnded(this.heard, this.silenceMs)) this.utteranceEnded();
		else if (
			!this.continuous &&
			this.heard.phase === "waiting" &&
			this.heard.waitedMs >= VOICE_NO_SPEECH_MS
		) {
			this.giveUp();
		}
	}

	/** While nobody speaks nothing piles up; the clock is the utterance's own. */
	private followUtterance(before: SpeechPhase): void {
		if (this.heard.phase === "waiting") {
			this.recorder?.keep(WAITING_KEEP_MS);
			if (before !== "waiting") this.clearLimit();
		} else if (before === "waiting") {
			if (this.heard.phase === "speaking") this.recorder?.keep(LEAD_MS);
			this.startLimit();
		}
	}

	private utteranceEnded(): void {
		const recording = this.recorder?.heard();
		if (!recording || !soundsSpoken(recording.samples, recording.sampleRate)) {
			if (this.continuous) this.listenAgain("not-voice");
			else {
				// What was recorded stays: it can still be asked to be written down.
				this.heard = { ...SPEECH_NOT_STARTED, waitedMs: this.heard.waitedMs };
				this.set("recording", "not-voice");
			}
			return;
		}
		if (!this.continuous) {
			void this.stopAndSend();
			return;
		}
		this.clearLimit();
		this.recorder?.keep(0);
		void this.send(wavOf(recording));
	}

	private listenAgain(notice: VoiceNotice | null): void {
		this.clearLimit();
		this.recorder?.keep(0);
		this.heard = SPEECH_NOT_STARTED;
		this.set("recording", notice);
	}

	/**
	 * Nobody was heard. Not transcribed, because an engine given a silent room
	 * writes a sentence of its own; kept to be sent on request, because a voice
	 * too quiet for this to notice may still be in it.
	 */
	private giveUp(): void {
		const recording = this.releaseRecorder();
		const empty = !recording || isSilent(recording.samples, recording.sampleRate);
		this.held = empty ? null : wavOf(recording);
		this.end("silent", !empty);
	}

	private async stopAndSend(): Promise<void> {
		if (this.state.status !== "recording") return;
		const recording = this.releaseRecorder();
		if (!recording || isSilent(recording.samples, recording.sampleRate)) {
			this.end("silent");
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
		this.end(null);
	};

	/** Another pane is in front: words for the last one must not reach it. */
	leavePane = (): void => {
		const { continuous } = this;
		this.cancel();
		if (continuous) this.end("ended-pane");
	};

	/** Take the message away, and nothing else. */
	dismiss = (): void => {
		if (this.state.status === "idle") this.cancel();
		else this.set(this.state.status);
	};

	/**
	 * The page went out of sight. The microphone goes, and what was said so far
	 * is transcribed rather than lost: from here it only ever lands in the draft.
	 */
	leave = (): void => {
		void this.finish("ended-hidden");
	};

	private begin(): AbortController {
		this.run.abort();
		this.run = new AbortController();
		return this.run;
	}

	private async send(wav: Uint8Array<ArrayBuffer>): Promise<void> {
		const run = this.begin();
		this.held = wav;
		this.set("transcribing");
		try {
			const text = (await this.transcribe(wav, run.signal)).trim();
			if (run.signal.aborted) return;
			this.held = null;
			if (this.continuous) {
				if (!text) return this.listenAgain("not-voice");
				this.set("holding");
				this.deps.onText(text, true);
				return;
			}
			const handsFree = this.silenceMs !== null;
			this.end(text ? this.note : "silent");
			if (text) this.deps.onText(text, handsFree);
		} catch (err) {
			if (run.signal.aborted) return;
			this.releaseRecorder();
			// Sent again by a tap, it is the person's to send.
			this.end(err instanceof TranscribeError ? err.notice : "transcribe-failed", true);
		}
	}

	private async transcribe(wav: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<string> {
		const waits = this.continuous ? [...VOICE_RETRY_AFTER_MS] : [];
		for (;;) {
			try {
				return await this.deps.transcribe(wav, signal);
			} catch (err) {
				const wait = waits.shift();
				const lasting = err instanceof TranscribeError && err.notice === "not-configured";
				if (signal.aborted || wait === undefined || lasting) throw err;
				await new Promise((resolve) => setTimeout(resolve, wait));
				if (signal.aborted) throw err;
			}
		}
	}

	private startLimit(): void {
		this.clearLimit();
		this.startedAt = Date.now();
		this.limit = setTimeout(() => void this.finish("ended-limit"), VOICE_MAX_MS);
	}

	private clearLimit(): void {
		if (this.limit) clearTimeout(this.limit);
		this.limit = null;
	}

	private releaseRecorder() {
		this.clearLimit();
		const recording = this.recorder?.stop() ?? null;
		this.recorder = null;
		return recording;
	}

	/** Nothing is under way any more. */
	private end(notice: VoiceNotice | null, canRetry = false): void {
		this.silenceMs = null;
		this.continuous = false;
		this.note = null;
		this.set("idle", notice, canRetry);
	}

	private set(status: VoiceStatus, notice: VoiceNotice | null = null, canRetry = false): void {
		this.state = { status, notice, canRetry, ...(this.continuous && { continuous: true }) };
		for (const listener of this.listeners) listener();
	}
}
