// Opens a rex.data.terminal.v1 connection to one block and dumps every frame
// it receives, so the wire format can be read off real traffic.
// Usage: bun proto/research/probe-data.ts <session> <block> <seconds> <outdir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { rexClient, rexWebSocket } from '../../backend/src/services/rex/rex-client';

const [sessionId, blockId, secs = '5', outDir = 'proto/research/frames'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
await rexClient.attach(sessionId);
const tk = await rexClient.call<{ ticket: string }>('data.connect', {
  session_id: sessionId,
  block_id: blockId,
  data_ref_id: 'terminal',
  subprotocol: 'rex.data.terminal.v1',
});
const ws = rexWebSocket('/api/data', ['rex.data.terminal.v1']);
let n = 0;
let total = 0;
ws.on('open', () => ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(tk.ticket, 'base64url')])));
ws.on('message', (data: Buffer) => {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
  total += b.length;
  const head = b.subarray(0, 16);
  console.log(`#${n} len=${b.length} hex=${head.toString('hex')} ascii=${JSON.stringify(head.toString('latin1'))}`);
  writeFileSync(`${outDir}/${String(n).padStart(4, '0')}.bin`, b);
  n++;
});
ws.on('close', (c, r) => console.log('close', c, r.toString()));
setTimeout(() => {
  console.log(`frames=${n} bytes=${total}`);
  ws.close();
  process.exit(0);
}, Number(secs) * 1000);
