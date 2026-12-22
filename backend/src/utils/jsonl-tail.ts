import { open } from 'node:fs/promises';

const CHUNK_BYTES = 4 * 1024 * 1024;
const BACKWARD_CHUNK_BYTES = 256 * 1024;
const NEWLINE = 0x0a;

/** Whether byte `offset` is just past a newline, i.e. a line starts there. */
export async function endsLine(filePath: string, offset: number): Promise<boolean> {
  const handle = await open(filePath, 'r');
  try {
    const byte = new Uint8Array(1);
    const { bytesRead } = await handle.read(byte, 0, 1, offset - 1);
    return bytesRead === 1 && byte[0] === NEWLINE;
  } finally {
    await handle.close();
  }
}

/** The bytes from `from` up to `to`, fewer where the file ends first. */
export async function readBytes(filePath: string, from: number, to: number): Promise<Uint8Array> {
  const handle = await open(filePath, 'r');
  try {
    const bytes = new Uint8Array(to - from);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, from);
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** How much of a file is compared to tell that it is still the one that was read. */
export const MARK_BYTES = 256;

/**
 * What comes right before `end`, to be compared before reading on from there:
 * a file written over in place, or deleted and made again, can keep its inode
 * and be longer than it was.
 */
export async function markBefore(filePath: string, end: number): Promise<number> {
  return Bun.hash.crc32(await readBytes(filePath, Math.max(0, end - MARK_BYTES), end));
}

/**
 * Hands every complete line from byte `from` to the end of the file (or to
 * `to`, a line boundary) to `onLine`, and returns the offset just past the
 * last newline. A line still
 * being written has no newline yet, so it is left for the next call rather
 * than parsed in halves. Splitting on the newline byte is safe for UTF-8: 0x0a
 * never occurs inside a multi-byte sequence.
 *
 * Returns `null` when the file is shorter than `from`, i.e. it was replaced or
 * truncated and an offset into it no longer means anything.
 *
 * With `containing`, only the lines holding those bytes are decoded and handed
 * over, so a file that is mostly something else costs little more than its read.
 */
export async function readCompleteLines(
  filePath: string,
  from: number,
  onLine: (line: string) => void,
  to?: number,
  containing?: string,
): Promise<number | null> {
  const wanted = containing === undefined ? null : Buffer.from(containing);
  const handle = await open(filePath, 'r');
  try {
    const { size: fileSize } = await handle.stat();
    if (fileSize < from) return null;
    const size = to === undefined ? fileSize : Math.min(fileSize, to);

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
        if (end > start) {
          const line = bytes.subarray(start, end);
          if (!wanted || Buffer.from(line.buffer, line.byteOffset, line.length).includes(wanted)) onLine(decoder.decode(line));
        }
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

/**
 * Hands the complete lines before byte `end` to `onLine`, last first, with the
 * offset each starts at, until `onLine` returns true or the file's start is
 * reached. Bytes between the last newline and `end` are a line still being
 * written and are skipped. Reads only as far back as it is asked to go, so
 * the end of a transcript costs the size of the end and not of the file.
 */
export async function readLinesBackward(
  filePath: string,
  end: number,
  onLine: (line: string, start: number) => boolean | void,
): Promise<void> {
  const handle = await open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const decoder = new TextDecoder();
    let position = Math.min(end, size);
    // The bytes not yet handed over, from `position`; they end just before a
    // newline once `terminated` is set.
    let pending = new Uint8Array(0);
    let terminated = false;

    while (position > 0) {
      // Doubled while one line goes on: each read copies what is pending, and
      // a line can be tens of megabytes.
      const length = Math.min(Math.max(BACKWARD_CHUNK_BYTES, pending.length), position);
      position -= length;
      const chunk = new Uint8Array(length + pending.length);
      const { bytesRead } = await handle.read(chunk, 0, length, position);
      if (bytesRead < length) return;
      chunk.set(pending, length);
      pending = chunk;

      if (!terminated) {
        const last = pending.lastIndexOf(NEWLINE);
        if (last === -1) continue;
        pending = pending.subarray(0, last);
        terminated = true;
      }
      for (let nl = pending.lastIndexOf(NEWLINE); nl !== -1; nl = pending.lastIndexOf(NEWLINE)) {
        if (nl + 1 < pending.length && onLine(decoder.decode(pending.subarray(nl + 1)), position + nl + 1)) return;
        pending = pending.subarray(0, nl);
      }
      // Copy out of the chunk so the next read does not keep it alive whole.
      pending = pending.slice();
    }
    if (terminated && pending.length > 0) onLine(decoder.decode(pending), 0);
  } finally {
    await handle.close();
  }
}
