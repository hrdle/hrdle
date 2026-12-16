/** Mono 16-bit little-endian samples and their rate. */
export interface Pcm {
  samples: Int16Array;
  sampleRate: number;
}

/** The samples of a mono 16-bit WAV, which is what both microphones are sent as. */
export function readWav(wav: Uint8Array): Pcm {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
  if (wav.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let sampleRate = 0;
  for (let at = 12; at + 8 <= wav.length; ) {
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (tag(at) === 'fmt ') {
      const [format, channels, bits] = [0, 2, 14].map((o) => view.getUint16(body + o, true));
      if (format !== 1 || channels !== 1 || bits !== 16) throw new Error('expected mono 16-bit PCM');
      sampleRate = view.getUint32(body + 4, true);
    } else if (tag(at) === 'data') {
      if (!sampleRate) break;
      const bytes = Math.min(size, wav.length - body) & ~1;
      // Copied: a view of 16-bit samples must start on an even byte, and a Buffer's slice is not a copy.
      const pcm = Uint8Array.from(wav.subarray(body, body + bytes));
      return { samples: new Int16Array(pcm.buffer), sampleRate };
    }
    at = body + size + (size & 1);
  }
  throw new Error('WAV file without audio');
}

/**
 * The model hears a request whole, at a time and memory that grow with the
 * square of its length, and can lose a sentence out of a long one. Cut at the
 * quietest point in this range, as the model's own package does; shorter
 * pieces were measured and are less accurate.
 */
const CUT_FROM_SECONDS = 22;
const CUT_BY_SECONDS = 30;
const CUT_WINDOW_SECONDS = 0.1;

export function splitAtQuiet({ samples, sampleRate }: Pcm): Int16Array[] {
  const from = CUT_FROM_SECONDS * sampleRate;
  const by = CUT_BY_SECONDS * sampleRate;
  const window = Math.round(CUT_WINDOW_SECONDS * sampleRate);
  const pieces: Int16Array[] = [];
  let rest = samples;
  while (rest.length > by) {
    let cut = from;
    let quietest = Number.POSITIVE_INFINITY;
    for (let at = from; at + window <= by; at += window >> 1) {
      const energy = meanSquare(rest.subarray(at, at + window));
      if (energy < quietest) {
        quietest = energy;
        cut = at + (window >> 1);
      }
    }
    pieces.push(rest.subarray(0, cut));
    rest = rest.subarray(cut);
  }
  pieces.push(rest);
  return pieces;
}

function meanSquare(samples: Int16Array): number {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return samples.length ? sum / samples.length : 0;
}

/** The loudest tenth of a second, as a fraction of full scale. */
export function loudest({ samples, sampleRate }: Pcm): number {
  const window = Math.max(1, Math.round(sampleRate / 10));
  let most = 0;
  for (let at = 0; at < samples.length; at += window) {
    most = Math.max(most, meanSquare(samples.subarray(at, at + window)));
  }
  return Math.sqrt(most) / 0x8000;
}
