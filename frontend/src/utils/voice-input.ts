import { VOICE_SAMPLE_RATE, encodeWav, isSilent, resample } from "./voice-audio";
import { type VoiceFailure, type VoiceRecorder, VoiceRecorderError } from "./voice-recorder";

/** How long one recording may run before it is transcribed as it stands. */
export const VOICE_MAX_MS = 120_000;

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
	openRecorder: (onInterrupted: () => void) => Promise<VoiceRecorder>;
	transcribe: (wav: Uint8Array<ArrayBuffer>, signal: AbortSignal) => Promise<string>;
	onText: (text: string) => void;
	/** The page is not on screen, so a microphone must not be left open. */
	isHidden: () => boolean;
}

const IDLE: VoiceState = { status: "idle", notice: null, canRetry: false };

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

	constructor(private deps: VoiceInputDeps) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	getState = (): VoiceState => this.state;

	level = (): number => this.recorder?.level() ?? 0;

	elapsedMs = (): number => (this.recorder ? Date.now() - this.startedAt : 0);

	start = async (): Promise<void> => {
		if (this.state.status !== "idle") return;
		const run = this.begin();
		this.held = null;
		this.set({ status: "starting", notice: null, canRetry: false });
		try {
			const recorder = await this.deps.openRecorder(() => {
				if (!run.signal.aborted) void this.finish();
			});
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

	/** Stop recording and transcribe what was said. */
	finish = async (): Promise<void> => {
		if (this.state.status !== "recording") return;
		const recording = this.releaseRecorder();
		if (!recording || isSilent(recording.samples, recording.sampleRate)) {
			this.set({ status: "idle", notice: "silent", canRetry: false });
			return;
		}
		await this.send(
			encodeWav(
				resample(recording.samples, recording.sampleRate, VOICE_SAMPLE_RATE),
				VOICE_SAMPLE_RATE,
			),
		);
	};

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
	 * is transcribed rather than lost: it only ever lands in the draft.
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
			if (text) this.deps.onText(text);
		} catch (err) {
			if (run.signal.aborted) return;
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
