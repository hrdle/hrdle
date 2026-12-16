/** What the server's transcription route and every engine behind it accept. */
export const VOICE_SAMPLE_RATE = 16000;

/**
 * Under this the loudest moment is a muted or dead microphone rather than a
 * quiet speaker (about -54 dBFS). Kept low on purpose: an utterance dropped
 * here is one the person has to say again with nothing to show why, while a
 * silent clip sent by mistake comes back empty.
 */
const SILENCE_RMS = 0.002;

/** Shorter than this is a double tap, not speech. */
const MIN_SECONDS = 0.3;

/** Zero crossings of the kernel on each side; more is a sharper cut-off. */
const KERNEL_HALF_WIDTH = 12;

export function joinChunks(chunks: Float32Array[]): Float32Array {
	const joined = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
	let at = 0;
	for (const chunk of chunks) {
		joined.set(chunk, at);
		at += chunk.length;
	}
	return joined;
}

export function rms(samples: Float32Array): number {
	if (samples.length === 0) return 0;
	let sum = 0;
	for (const s of samples) sum += s * s;
	return Math.sqrt(sum / samples.length);
}

/** Whether a recording holds nothing worth sending. */
export function isSilent(samples: Float32Array, sampleRate: number): boolean {
	if (samples.length < sampleRate * MIN_SECONDS) return true;
	const window = Math.max(1, Math.round(sampleRate / 10));
	for (let at = 0; at < samples.length; at += window) {
		if (rms(samples.subarray(at, at + window)) >= SILENCE_RMS) return false;
	}
	return true;
}

function gcd(a: number, b: number): number {
	return b === 0 ? a : gcd(b, a % b);
}

/**
 * Resample with a windowed-sinc low-pass.
 *
 * Done here rather than by asking the AudioContext for 16kHz: Firefox refuses
 * to connect a microphone to a context at another rate. The low-pass is what
 * keeps the sibilants above 8kHz from folding back into the speech band, which
 * picking every third sample would do.
 */
export function resample(input: Float32Array, from: number, to: number): Float32Array {
	if (from === to) return input;
	const divisor = gcd(from, to);
	const phases = to / divisor;
	const step = from / divisor;
	const cutoff = Math.min(1, to / from);
	const reach = Math.ceil(KERNEL_HALF_WIDTH / cutoff);
	const taps = reach * 2;

	// The ratio is rational, so the kernel is only ever sampled at `phases`
	// offsets and can be tabulated once.
	const kernel = new Float32Array(phases * taps);
	for (let phase = 0; phase < phases; phase++) {
		let sum = 0;
		for (let tap = 0; tap < taps; tap++) {
			const x = tap - reach + 1 - phase / phases;
			const sinc = x === 0 ? 1 : Math.sin(Math.PI * x * cutoff) / (Math.PI * x * cutoff);
			const hann = Math.abs(x) >= reach ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * x) / reach);
			const weight = sinc * hann;
			kernel[phase * taps + tap] = weight;
			sum += weight;
		}
		for (let tap = 0; tap < taps; tap++) kernel[phase * taps + tap] /= sum;
	}

	const output = new Float32Array(Math.floor((input.length * to) / from));
	for (let i = 0; i < output.length; i++) {
		const position = i * step;
		const base = Math.floor(position / phases) - reach + 1;
		const row = (position % phases) * taps;
		let sum = 0;
		for (let tap = 0; tap < taps; tap++) {
			const at = base + tap;
			if (at >= 0 && at < input.length) sum += input[at] * kernel[row + tap];
		}
		output[i] = sum;
	}
	return output;
}

/** A 16-bit mono WAV file. */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(44 + samples.length * 2);
	const view = new DataView(bytes.buffer);
	const ascii = (at: number, text: string) => {
		for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i));
	};
	ascii(0, "RIFF");
	view.setUint32(4, 36 + samples.length * 2, true);
	ascii(8, "WAVE");
	ascii(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	ascii(36, "data");
	view.setUint32(40, samples.length * 2, true);
	for (let i = 0; i < samples.length; i++) {
		const s = Math.max(-1, Math.min(1, samples[i]));
		view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
	}
	return bytes;
}

/**
 * Put spoken words into a draft at the caret. Nothing already written is
 * replaced. A space goes in only where two Latin words would otherwise run
 * together; Japanese is written without one.
 */
export function insertSpoken(
	draft: string,
	caret: number,
	spoken: string,
): { text: string; caret: number } {
	const at = Math.max(0, Math.min(draft.length, caret));
	const before = draft.slice(0, at);
	const after = draft.slice(at);
	const words = spoken.trim();
	const lead = /[A-Za-z0-9.,!?;:]$/.test(before) && /^[A-Za-z0-9]/.test(words) ? " " : "";
	const trail = /[A-Za-z0-9.,!?;:]$/.test(words) && /^[A-Za-z0-9]/.test(after) ? " " : "";
	const inserted = lead + words + trail;
	return { text: before + inserted + after, caret: at + inserted.length };
}
