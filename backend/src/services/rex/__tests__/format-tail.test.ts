import { describe, expect, test } from 'bun:test';
import { FORMAT_PART_BYTES, formatTail } from '../format-tail';

/** A block whose `format` output is `output`, served the way Rex serves it. */
function fakeRex(output: string, chunk = FORMAT_PART_BYTES) {
  const bytes = Buffer.from(output);
  const calls: Array<{ method: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    async blockCall<T>(_s: string, _b: string, method: string, args: Record<string, unknown> = {}): Promise<T> {
      calls.push({ method, args });
      if (method === 'format') {
        if (bytes.length <= FORMAT_PART_BYTES) return { content: output } as T;
        return { content: bytes.subarray(0, FORMAT_PART_BYTES).toString(), id: 7, total: bytes.length, eof: false } as T;
      }
      const offset = Number(args.offset);
      const end = Math.min(bytes.length, offset + chunk);
      return { id: 7, data: bytes.subarray(offset, end).toString(), total: bytes.length, eof: end >= bytes.length } as T;
    },
  };
}

describe('formatTail', () => {
  test('a short output comes back whole from one call', async () => {
    const rex = fakeRex('a\nb\nc');
    expect(await formatTail(rex, 's', 'b', { format: 'vt' })).toBe('a\nb\nc');
    expect(rex.calls).toHaveLength(1);
    expect(rex.calls[0].args).toEqual({ format: 'vt', max_bytes: FORMAT_PART_BYTES });
  });

  test('past a megabyte the end is read, starting at a whole row', async () => {
    const rows = Array.from({ length: 200_000 }, (_, i) => `row ${i}`);
    const rex = fakeRex(rows.join('\n'), 300_000);
    const text = await formatTail(rex, 's', 'b', { format: 'text' });
    const got = text.split('\n');
    expect(got.at(-1)).toBe('row 199999');
    expect(rows).toContain(got[0]);
    expect(got.length).toBeGreaterThan(1000);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(FORMAT_PART_BYTES);
    // read in several parts, each from where the last one ended
    expect(rex.calls.filter((c) => c.method === 'blob_read').length).toBeGreaterThan(1);
  });
});
