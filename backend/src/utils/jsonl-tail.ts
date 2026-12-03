import { open } from 'node:fs/promises';

const CHUNK_BYTES = 4 * 1024 * 1024;
const NEWLINE = 0x0a;

/**
 * Hands every complete line from byte `from` to the end of the file to
 * `onLine`, and returns the offset just past the last newline. A line still
 * being written has no newline yet, so it is left for the next call rather
 * than parsed in halves. Splitting on the newline byte is safe for UTF-8: 0x0a
 * never occurs inside a multi-byte sequence.
 *
 * Returns `null` when the file is shorter than `from`, i.e. it was replaced or
 * truncated and an offset into it no longer means anything.
 */
export async function readCompleteLines(
  filePath: string,
  from: number,
  onLine: (line: string) => void,
): Promise<number | null> {
  const handle = await open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    if (size < from) return null;

    const decoder = new TextDecoder();
    let position = from;
    let lineStart = from;
    let carry = new Uint8Array(0);

    while (position < size) {
      const chunk = new Uint8Array(Math.min(CHUNK_BYTES, size - position));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
      if (bytesRead === 0) break;
      position += bytesRead;

      let bytes = chunk.subarray(0, bytesRead);
      if (carry.length > 0) {
        const joined = new Uint8Array(carry.length + bytes.length);
        joined.set(carry);
        joined.set(bytes, carry.length);
        bytes = joined;
      }

      let start = 0;
      for (let end = bytes.indexOf(NEWLINE); end !== -1; end = bytes.indexOf(NEWLINE, start)) {
        if (end > start) onLine(decoder.decode(bytes.subarray(start, end)));
        start = end + 1;
      }
      lineStart = position - (bytes.length - start);
      carry = bytes.slice(start);
    }

    return lineStart;
  } finally {
    await handle.close();
  }
}
