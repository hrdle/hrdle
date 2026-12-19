import { describe, expect, it } from 'bun:test';
import { readGgufString, setGgufString } from '../gguf';
import { makeGguf } from './fake-gguf';

const DATA = Uint8Array.from({ length: 64 }, (_, i) => i);

function dataOf(file: Uint8Array): Uint8Array {
  return file.subarray(file.length - DATA.length);
}

describe('setGgufString', () => {
  it('replaces a value with a shorter one and keeps the tensor data whole', () => {
    const src = makeGguf({ 'general.name': 'x', 'tokenizer.ggml.pre': 'gpt2-small-japanese-char' }, DATA);
    const out = setGgufString(src, 'tokenizer.ggml.pre', 'default');
    expect(readGgufString(out, 'tokenizer.ggml.pre')).toBe('default');
    expect(readGgufString(out, 'general.name')).toBe('x');
    expect([...dataOf(out)]).toEqual([...DATA]);
    expect((out.length - DATA.length) % 32).toBe(0);
  });

  it('replaces a value with a longer one', () => {
    const src = makeGguf({ 'tokenizer.ggml.pre': 'a' }, DATA);
    const out = setGgufString(src, 'tokenizer.ggml.pre', 'a much longer value than before, past the padding');
    expect(readGgufString(out, 'tokenizer.ggml.pre')).toBe('a much longer value than before, past the padding');
    expect([...dataOf(out)]).toEqual([...DATA]);
  });

  it('refuses a file that is not GGUF and a missing key', () => {
    expect(() => setGgufString(new Uint8Array(32), 'k', 'v')).toThrow('not a GGUF');
    const src = makeGguf({ 'general.name': 'x' }, DATA);
    expect(() => setGgufString(src, 'tokenizer.ggml.pre', 'default')).toThrow('no tokenizer.ggml.pre');
  });
});
