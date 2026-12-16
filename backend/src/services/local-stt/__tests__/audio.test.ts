import { describe, expect, it } from 'bun:test';
import { loudest, readWav, splitAtQuiet } from '../audio';
import { readZipEntry } from '../zip';
import { makeWav, makeZip } from './fake-engine';

const RATE = 16_000;
const noise = (seconds: number) =>
  Int16Array.from({ length: seconds * RATE }, (_, i) => (i % 2 ? 8000 : -8000));

describe('readWav', () => {
  it('reads the samples and the rate', () => {
    const { samples, sampleRate } = readWav(makeWav(Int16Array.of(1, -2, 3), 48_000));
    expect([...samples]).toEqual([1, -2, 3]);
    expect(sampleRate).toBe(48_000);
  });

  it('reads a data chunk whose declared size runs past the file', () => {
    const wav = makeWav(Int16Array.of(1, 2));
    new DataView(wav.buffer, wav.byteOffset).setUint32(40, 0xffffffff, true);
    expect([...readWav(wav).samples]).toEqual([1, 2]);
  });

  it('refuses what is not mono 16-bit PCM', () => {
    const stereo = makeWav(Int16Array.of(1, 2));
    stereo[22] = 2;
    expect(() => readWav(stereo)).toThrow();
    expect(() => readWav(new TextEncoder().encode('OggS and the rest'))).toThrow();
    expect(() => readWav(new Uint8Array(0))).toThrow();
  });
});

describe('splitAtQuiet', () => {
  it('leaves anything up to thirty seconds whole', () => {
    expect(splitAtQuiet({ samples: noise(30), sampleRate: RATE })).toHaveLength(1);
  });

  it('cuts a longer recording in the pause, losing nothing', () => {
    const samples = noise(50);
    samples.fill(0, 25 * RATE, 25.5 * RATE);
    const pieces = splitAtQuiet({ samples, sampleRate: RATE });
    expect(pieces).toHaveLength(2);
    expect(pieces[0].length / RATE).toBeGreaterThanOrEqual(25);
    expect(pieces[0].length / RATE).toBeLessThanOrEqual(25.5);
    expect(pieces[0].length + pieces[1].length).toBe(samples.length);
  });

  it('still cuts where there is no pause', () => {
    const pieces = splitAtQuiet({ samples: noise(120), sampleRate: RATE });
    expect(pieces.every((piece) => piece.length <= 30 * RATE)).toBe(true);
  });
});

it('measures the loudest moment, not the average', () => {
  const samples = new Int16Array(10 * RATE);
  samples.set(noise(1), 5 * RATE);
  expect(loudest({ samples, sampleRate: RATE })).toBeCloseTo(8000 / 0x8000, 2);
  expect(loudest({ samples: new Int16Array(0), sampleRate: RATE })).toBe(0);
});

describe('readZipEntry', () => {
  it('takes one file out, deflated or stored', () => {
    const files = { 'a.txt': 'first', speech: 'the program '.repeat(50) };
    expect(readZipEntry(makeZip(files), 'speech').toString()).toBe(files.speech);
    expect(readZipEntry(makeZip(files, 0), 'speech').toString()).toBe(files.speech);
  });

  it('says what is wrong with anything else', () => {
    expect(() => readZipEntry(makeZip({ a: 'x' }), 'speech')).toThrow('speech is not in the zip');
    expect(() => readZipEntry(Buffer.from('<html>not found</html>'), 'speech')).toThrow('not a zip');
  });
});
