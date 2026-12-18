// Runs inside a Rex block. Prints a marker, waits for one key, then writes a
// recording's chunks with their original timing and stays alive, so the
// screen it leaves can still be read.
// Usage: bun replay.ts <file.rec>
import { readFileSync } from 'node:fs';

const data = readFileSync(process.argv[2]);
const chunks: Array<{ t: number; bytes: Uint8Array }> = [];
for (let i = 0; i < data.length; ) {
  const t = data.readDoubleLE(i);
  const len = data.readUInt32LE(i + 8);
  chunks.push({ t, bytes: data.subarray(i + 12, i + 12 + len) });
  i += 12 + len;
}

process.stdout.write('\x1b[H\x1b[2J\x1b[3JREPLAY-READY\r\n');
process.stdin.setRawMode?.(true);
process.stdin.once('data', async () => {
  process.stdin.pause();
  // Every pipeline under test starts from the same empty screen.
  await write('\x1b[0m\x1b[H\x1b[2J\x1b[3J');
  const t0 = performance.now();
  for (const c of chunks) {
    const wait = c.t - (performance.now() - t0);
    if (wait > 1) await Bun.sleep(wait);
    await write(c.bytes);
  }
  setInterval(() => {}, 1 << 30);
});

function write(b: Uint8Array | string): Promise<void> {
  return new Promise((resolve) => {
    if (process.stdout.write(b)) resolve();
    else process.stdout.once('drain', () => resolve());
  });
}
