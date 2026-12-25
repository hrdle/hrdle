import { createReadStream, createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
/** The end record and the longest comment it may carry. */
const END_BYTES = 22 + 0xffff;

/**
 * Write one file of a zip on disk to `dest`. Bun reads no zip, and `unzip` is
 * not installed everywhere hrdle is. The archive has been checked against its
 * digest by then, so this reads the plain format and nothing defensive.
 *
 * Streamed, because a program can be 180MB unpacked and the memory a server
 * once needed is not given back.
 */
export async function extractZipEntry(zip: string, name: string, dest: string): Promise<void> {
  const entry = await findEntry(zip, name);
  if (entry.method !== 0 && entry.method !== 8) throw new Error(`zip method ${entry.method} is not supported`);
  // `end` is inclusive, so an empty entry has no range to ask for.
  if (entry.size === 0) throw new Error(`${name} is empty in the zip`);
  const packed = createReadStream(zip, { start: entry.start, end: entry.start + entry.size - 1 });
  const out = createWriteStream(dest);
  if (entry.method === 0) await pipeline(packed, out);
  else await pipeline(packed, createInflateRaw(), out);
}

async function findEntry(zip: string, name: string): Promise<{ method: number; size: number; start: number }> {
  const file = await open(zip, 'r');
  try {
    const { size: length } = await file.stat();
    const read = async (at: number, bytes: number) => {
      const buffer = Buffer.alloc(Math.min(bytes, length - at));
      await file.read(buffer, 0, buffer.length, at);
      return buffer;
    };
    const tail = await read(Math.max(0, length - END_BYTES), END_BYTES);
    let end = tail.length - 22;
    while (end >= 0 && tail.readUInt32LE(end) !== END_OF_DIRECTORY) end--;
    if (end < 0) throw new Error('not a zip file');
    const directory = await read(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
    let at = 0;
    for (let i = tail.readUInt16LE(end + 10); i > 0; i--) {
      if (directory.readUInt32LE(at) !== DIRECTORY_ENTRY) break;
      const nameLength = directory.readUInt16LE(at + 28);
      if (directory.toString('utf8', at + 46, at + 46 + nameLength) === name) {
        const local = directory.readUInt32LE(at + 42);
        // The local header's own lengths: its extra field differs from the directory's.
        const header = await read(local, 30);
        return {
          method: directory.readUInt16LE(at + 10),
          size: directory.readUInt32LE(at + 20),
          start: local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28),
        };
      }
      at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
    }
    throw new Error(`${name} is not in the zip`);
  } finally {
    await file.close();
  }
}
