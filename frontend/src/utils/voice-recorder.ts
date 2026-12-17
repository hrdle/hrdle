import { joinChunks, rms } from "./voice-audio";

export type VoiceFailure =
	| "insecure"
	| "unsupported"
	| "denied"
	| "no-device"
	| "busy"
	| "failed";

export class VoiceRecorderError extends Error {
	constructor(readonly reason: VoiceFailure) {
		super(reason);
	}
}

export interface Recording {
	samples: Float32Array;
	sampleRate: number;
}

export interface VoiceRecorder {
	/** How loud the last moment was, 0 to 1. */
	level(): number;
	/** What has been heard and kept so far, still recording. */
	heard(): Recording;
	/** Forget everything but the last `ms`. */
	keep(ms: number): void;
	/** Let go of the microphone and hand over what was heard. */
	stop(): Recording;
}

/**
 * The worklet's module, loaded from a Blob: a file of its own would have to be
 * kept out of the bundler's inlining, which turns a small one into a `data:`
 * URL that not every browser loads a worklet from.
 */
const CAPTURE_WORKLET = `
class VoiceCapture extends AudioWorkletProcessor {
	constructor() {
		super();
		this.chunk = new Float32Array(1024);
		this.filled = 0;
	}
	process(inputs) {
		const input = inputs[0] && inputs[0][0];
		if (!input) return true;
		for (let i = 0; i < input.length; i++) {
			this.chunk[this.filled++] = input[i];
			if (this.filled === this.chunk.length) {
				this.port.postMessage(this.chunk, [this.chunk.buffer]);
				this.chunk = new Float32Array(1024);
				this.filled = 0;
			}
		}
		return true;
	}
}
registerProcessor("voice-capture", VoiceCapture);
`;

function reasonOf(err: unknown): VoiceFailure {
	const name = err instanceof DOMException ? err.name : "";
	if (name === "NotAllowedError" || name === "SecurityError") return "denied";
	if (name === "NotFoundError" || name === "OverconstrainedError") return "no-device";
	if (name === "NotReadableError" || name === "AbortError") return "busy";
	return "failed";
}

/**
 * How long a muted microphone counts as taken. A phone call mutes it rather
 * than ending it, and so, for an instant, does a change of headset.
 */
const MUTED_MS = 2000;

/**
 * Open the microphone and start recording.
 *
 * Samples are taken from the audio graph rather than from MediaRecorder, whose
 * container differs per browser (WebM on Chrome, MP4 on Safari) while the
 * server takes WAV.
 *
 * `onInterrupted` fires when the device or the system takes the microphone
 * back: a headset unplugged, a phone call on iOS. `onLevel` gets every piece
 * of the recording as it comes in, by the audio's own clock: a timer reading
 * `level()` would miss pieces whenever the page is busy.
 */
export async function openVoiceRecorder(
	onInterrupted: () => void,
	onLevel?: (level: number, ms: number) => void,
): Promise<VoiceRecorder> {
	if (!window.isSecureContext) throw new VoiceRecorderError("insecure");
	if (
		!navigator.mediaDevices?.getUserMedia ||
		typeof AudioContext === "undefined" ||
		typeof AudioWorkletNode === "undefined"
	) {
		throw new VoiceRecorderError("unsupported");
	}

	// Made before the first await: Safari starts a context only inside the tap
	// that asked for it, and waiting on the permission prompt ends that.
	const context = new AudioContext();
	void context.resume().catch(() => {});
	let stream: MediaStream | null = null;
	const release = () => {
		for (const track of stream?.getTracks() ?? []) track.stop();
		if (context.state !== "closed") void context.close().catch(() => {});
	};

	try {
		stream = await navigator.mediaDevices.getUserMedia({
			audio: {
				channelCount: 1,
				echoCancellation: true,
				noiseSuppression: true,
				autoGainControl: true,
			},
		});
		const moduleUrl = URL.createObjectURL(
			new Blob([CAPTURE_WORKLET], { type: "text/javascript" }),
		);
		try {
			await context.audioWorklet.addModule(moduleUrl);
		} finally {
			URL.revokeObjectURL(moduleUrl);
		}
		await context.resume();

		const chunks: Float32Array[] = [];
		let kept = 0;
		let muted: ReturnType<typeof setTimeout> | undefined;
		let level = 0;
		let stopped = false;
		const capture = new AudioWorkletNode(context, "voice-capture", {
			numberOfInputs: 1,
			numberOfOutputs: 1,
			channelCount: 1,
			channelCountMode: "explicit",
		});
		capture.port.onmessage = (event: MessageEvent<Float32Array>) => {
			if (stopped) return;
			chunks.push(event.data);
			kept += event.data.length;
			level = rms(event.data);
			onLevel?.(level, (event.data.length / context.sampleRate) * 1000);
		};
		context.createMediaStreamSource(stream).connect(capture);
		// A node runs only while something downstream pulls on it. Its output is
		// never written, so this plays silence.
		capture.connect(context.destination);

		for (const track of stream.getTracks()) {
			track.addEventListener("ended", onInterrupted);
			track.addEventListener("mute", () => {
				clearTimeout(muted);
				muted = setTimeout(() => {
					if (!stopped) onInterrupted();
				}, MUTED_MS);
			});
			track.addEventListener("unmute", () => clearTimeout(muted));
		}
		context.addEventListener("statechange", () => {
			if (!stopped && context.state !== "running") onInterrupted();
		});

		return {
			level: () => level,
			heard: () => ({ samples: joinChunks(chunks), sampleRate: context.sampleRate }),
			keep: (ms) => {
				const wanted = (ms / 1000) * context.sampleRate;
				while (chunks.length > 0 && kept - chunks[0].length >= wanted) {
					kept -= chunks[0].length;
					chunks.shift();
				}
			},
			stop: () => {
				stopped = true;
				clearTimeout(muted);
				capture.port.onmessage = null;
				const sampleRate = context.sampleRate;
				release();
				return { samples: joinChunks(chunks), sampleRate };
			},
		};
	} catch (err) {
		release();
		throw new VoiceRecorderError(reasonOf(err));
	}
}
