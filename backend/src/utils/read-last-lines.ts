import { open } from 'node:fs/promises';

const FIRST_CHUNK_BYTES = 64 * 1024;
/**
 * Where it stops looking. A transcript keeps its screenshots inline, so a few
 * hundred lines can be most of a file of hundreds of megabytes, and this is
 * read again each time a session writes.
 */
const MAX_TAIL_BYTES = 16 * 1024 * 1024;
const NEWLINE = 0x0a;

/**
 * One file after another: the first list after a start reads the end of every
 * session's, and together they held a gigabyte and everything else up.
 */
let lastRead: Promise<unknown> = Promise.resolve();

/**
 * The last `lineCount` lines of a file, or as many of them as its last 16MB
 * hold. Reads backward, each byte once.
 *
 * Empty lines are left out. None on any error (missing file, permission, etc.).
 */
export function readLastLines(filePath: string, lineCount: number): Promise<string[]> {
	const read = lastRead.then(() => readEnd(filePath, lineCount));
	lastRead = read;
	return read;
}

async function readEnd(filePath: string, lineCount: number): Promise<string[]> {
	try {
		const handle = await open(filePath, 'r');
		try {
			const { size } = await handle.stat();
			const floor = Math.max(0, size - MAX_TAIL_BYTES);
			const chunks: Buffer[] = [];
			let position = size;
			let newlines = 0;
			let length = FIRST_CHUNK_BYTES;
			// One more newline than lines: the one that ends the line before them.
			while (position > floor && newlines < lineCount) {
				const start = Math.max(floor, position - length);
				const chunk = Buffer.allocUnsafe(position - start);
				const { bytesRead } = await handle.read(chunk, 0, chunk.length, start);
				if (bytesRead < chunk.length) return [];
				for (let i = chunk.indexOf(NEWLINE); i !== -1; i = chunk.indexOf(NEWLINE, i + 1)) newlines++;
				chunks.unshift(chunk);
				position = start;
				length *= 2;
			}
			// Decoded line by line: one string of it all takes two bytes a character
			// as soon as one of them is Japanese, screenshots included.
			const bytes = Buffer.concat(chunks);
			const lines: string[] = [];
			let end = bytes.length;
			while (end > 0 && lines.length < lineCount) {
				const newline = bytes.lastIndexOf(NEWLINE, end - 1);
				// Cut somewhere inside this line, unless it is the file's first.
				if (newline === -1 && position > 0) break;
				if (newline + 1 < end) lines.push(bytes.toString('utf-8', newline + 1, end));
				end = newline;
			}
			return lines.reverse();
		} finally {
			await handle.close();
		}
	} catch {
		return [];
	}
}
