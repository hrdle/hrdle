import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

/** A file pinned by digest: what is fetched is this one or nothing. */
export interface Download {
  url: string;
  bytes: number;
  sha256: string;
}

/** A download that has sent nothing for this long has stalled. */
const STALL_MS = 60_000;

export class DownloadFailure extends Error {
  constructor(
    readonly reason: 'download' | 'corrupt',
    message: string,
  ) {
    super(message);
  }
}

/** Fetch to `path`, and throw unless it is exactly the file pinned. What was written so far is the caller's to delete. */
export async function downloadPinned(
  { url, bytes, sha256 }: Download,
  path: string,
  opts: { signal?: AbortSignal; onBytes?: (bytes: number) => void } = {},
): Promise<void> {
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(), STALL_MS);
  const file = await open(path, 'w');
  try {
    const signal = opts.signal ? AbortSignal.any([opts.signal, stalled.signal]) : stalled.signal;
    const res = await fetch(url, { signal });
    if (!res.ok || !res.body) throw new DownloadFailure('download', `${url} answered ${res.status}`);
    const hash = createHash('sha256');
    let received = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      clearTimeout(timer);
      timer = setTimeout(() => stalled.abort(), STALL_MS);
      received += chunk.length;
      if (received > bytes) break;
      hash.update(chunk);
      await file.writeFile(chunk);
      opts.onBytes?.(chunk.length);
    }
    if (received !== bytes || hash.digest('hex') !== sha256) {
      throw new DownloadFailure('corrupt', `${url} is not the file this version expects`);
    }
  } catch (err) {
    if (err instanceof DownloadFailure || opts.signal?.aborted) throw err;
    throw new DownloadFailure('download', `${url}: ${err instanceof Error ? err.message : err}`);
  } finally {
    clearTimeout(timer);
    await file.close();
  }
}
