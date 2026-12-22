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
 * The last `lineCount` lines of a file, or as many of them as its last 16MB
 * hold. Reads backward, each byte once.
 *
 * Returns an empty string on any error (missing file, permission, etc.).
 */
export async function readLastLines(filePath: string, lineCount: number): Promise<string> {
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
				if (bytesRead < chunk.length) return '';
				for (let i = chunk.indexOf(NEWLINE); i !== -1; i = chunk.indexOf(NEWLINE, i + 1)) newlines++;
				chunks.unshift(chunk);
				position = start;
				length *= 2;
			}
			const lines = Buffer.concat(chunks).toString('utf-8').split('\n');
			// Cut somewhere inside its first line, unless it is the file's own.
			if (position > 0) lines.shift();
			return lines.slice(-lineCount).join('\n');
		} finally {
			await handle.close();
		}
	} catch {
		return '';
	}
}
