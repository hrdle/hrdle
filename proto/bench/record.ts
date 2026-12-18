// Records a block's raw output with timing, for replaying the same bytes into
// every pipeline under test.
// Usage: bun record.ts <session> <block> <seconds> <out.rec>
// Record format: repeated [f64 ms since start][u32 length][bytes].
import { openSync, writeSync, closeSync } from 'node:fs';
import { rexClient, rexWebSocket } from '../../backend/src/services/rex/rex-client';

const [sessionId, blockId, secs, out] = process.argv.slice(2);
await rexClient.attach(sessionId);
// Every recording is made at one size, so a replay into a block of that size
// reproduces the screen exactly.
await rexClient.call('session.own_block', { session_id: sessionId, block_ids: [blockId] });
await rexClient.blockCall(sessionId, blockId, 'resize', { columns: 120, rows: 36 });
await Bun.sleep(300);
console.log('size', JSON.stringify(await rexClient.blockCall(sessionId, blockId, 'size')));
const tk = await rexClient.call<{ ticket: string }>('data.connect', {
  session_id: sessionId,
  block_id: blockId,
  data_ref_id: 'terminal',
  subprotocol: 'rex.data.terminal.v1',
});
const fd = openSync(out, 'w');
const ws = rexWebSocket('/api/data', ['rex.data.terminal.v1']);
let t0 = 0;
let bytes = 0;
let first = true;
ws.on('open', () => {
  ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(tk.ticket, 'base64url')]));
  console.log('ready');
});
ws.on('message', (data: Buffer) => {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
  if (first && b[0] === 0x81) {
    first = false;
    return;
  }
  if (b.subarray(0, 8).toString('latin1') === 'GHOSTSNP') return;
  if (!t0) t0 = performance.now();
  const head = Buffer.alloc(12);
  head.writeDoubleLE(performance.now() - t0, 0);
  head.writeUInt32LE(b.length, 8);
  writeSync(fd, head);
  writeSync(fd, b);
  bytes += b.length;
});
setTimeout(() => {
  closeSync(fd);
  console.log(`recorded ${bytes} bytes`);
  process.exit(0);
}, Number(secs) * 1000);
