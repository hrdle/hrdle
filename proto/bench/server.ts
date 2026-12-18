// The bench's server: one Rex block per box, served to the page in one of
// three ways.
//
//   viewport  what Hrdle does today: on output, after Hrdle's own debounce
//             (50ms, at most 5/s), read the screen with `format vt` through
//             Hrdle's own rexTransport.readScreen and send it as Hrdle's
//             PaneViewport JSON
//   raw       the block's raw output, forwarded as it comes, for xterm.js to
//             parse (preceded by a `format vt` of screen and scrollback)
//   cellwire  libghostty-vt here, restored from Rex's own snapshot, and only
//             changed cells sent, paced by the page's acknowledgements
//
// Run with REX_SOCKET pointing at the bench's own Rex server.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ServerWebSocket } from 'bun';
import { rexClient, rexWebSocket } from '../../backend/src/services/rex/rex-client';
import { rexTransport } from '../../backend/src/services/backend/rex-transport';
import { paneRefOf } from '../../backend/src/services/rex/rex-ids';
import type { ClientMessage } from '../cellwire/src/protocol';
import { CellwireStream, LibGhosttyVt, SnapshotReader, type VtTerminal } from '../cellwire/src/server';
import { cpuMs, rssBytes } from './rexenv';

const COLS = 120;
const ROWS = 36;
const PUSH_DEBOUNCE_MS = 50;
const PUSH_MIN_INTERVAL_MS = 200;
const READ_CAP = 1000;

type Mode = 'viewport' | 'raw' | 'cellwire';

interface Client {
  ws: ServerWebSocket<WsData>;
  stream?: CellwireStream;
  pushTimer?: ReturnType<typeof setTimeout> | null;
  lastPushAt: number;
  pushing?: boolean;
  pushAgain?: boolean;
}

interface Box {
  sessionId: string;
  blockId: string;
  ref: string;
  data?: import('ws').WebSocket;
  vt?: VtTerminal;
  clients: Set<Client>;
}

interface WsData {
  box: number;
  mode: Mode;
  client?: Client;
}

const port = Number(process.env.BENCH_PORT ?? 7791);
const rexPid = Number(process.env.REX_PID ?? 0);
const here = import.meta.dir;
const wasm = readFileSync(path.join(here, '../cellwire/wasm/ghostty-vt.wasm'));
const vtLib = await LibGhosttyVt.load(wasm);

let mode: Mode = 'cellwire';
let boxes: Box[] = [];
let sessionId = '';
const stats = { bytes: 0, messages: 0, reads: 0, failedReads: 0, cpu0: process.cpuUsage(), rex0: 0, t0: performance.now() };

function resetStats() {
  stats.bytes = 0;
  stats.messages = 0;
  stats.reads = 0;
  stats.failedReads = 0;
  stats.cpu0 = process.cpuUsage();
  stats.rex0 = rexPid ? cpuMs(rexPid) : 0;
  stats.t0 = performance.now();
}

function send(c: Client, data: string | Uint8Array) {
  const n = typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength;
  stats.bytes += n;
  stats.messages++;
  c.ws.send(data);
}

// --- viewport: Hrdle's current path -------------------------------------

async function captureViewport(box: Box) {
  stats.reads++;
  const screen = await rexTransport.readScreen(box.ref);
  if (!screen) {
    stats.failedReads++;
    return null;
  }
  const rows = ROWS;
  const lines = screen.text.split('\n').slice(0, rows);
  while (lines.length < rows) lines.push('');
  return {
    blockId: box.blockId,
    cols: COLS,
    rows,
    lines,
    cursor: { ...screen.cursor },
    modes: { altScreen: screen.altScreen, bracketedPaste: screen.bracketedPaste },
    historySize: Math.max(0, Math.min(screen.historyRows, READ_CAP - rows)),
    offset: 0,
    atTail: true,
  };
}

async function pushViewport(box: Box, c: Client) {
  if (c.pushing) {
    c.pushAgain = true;
    return;
  }
  c.pushing = true;
  c.lastPushAt = Date.now();
  try {
    const viewport = await captureViewport(box);
    if (viewport && c.ws.readyState === 1) send(c, JSON.stringify({ type: 'viewport', sessionId: box.sessionId, viewport }));
  } finally {
    c.pushing = false;
    if (c.pushAgain) {
      c.pushAgain = false;
      schedulePush(box, c);
    }
  }
}

function schedulePush(box: Box, c: Client) {
  if (c.pushTimer) return;
  const delay = Math.max(PUSH_DEBOUNCE_MS, PUSH_MIN_INTERVAL_MS - (Date.now() - c.lastPushAt));
  c.pushTimer = setTimeout(() => {
    c.pushTimer = null;
    void pushViewport(box, c);
  }, delay);
}

// --- Rex data connection, one per box -----------------------------------

async function openData(box: Box): Promise<void> {
  await rexClient.attach(box.sessionId);
  const tk = await rexClient.call<{ ticket: string }>('data.connect', {
    session_id: box.sessionId,
    block_id: box.blockId,
    data_ref_id: 'terminal',
    subprotocol: 'rex.data.terminal.v1',
  });
  const ws = rexWebSocket('/api/data', ['rex.data.terminal.v1']);
  box.data = ws;
  let first = true;
  let snap: SnapshotReader | null = null;
  await new Promise<void>((resolve, reject) => {
    ws.on('open', () => ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(tk.ticket, 'base64url')])));
    ws.on('error', reject);
    ws.on('message', (data: Buffer) => {
      const b = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (first && b[0] === 0x81) {
        first = false;
        snap = new SnapshotReader();
        return;
      }
      if (snap) {
        // The state this connection's output continues from; a long one
        // spans several messages, and output can follow it in the last.
        const p = snap.push(new Uint8Array(b));
        if (!p.snapshot) return;
        snap = null;
        if (mode === 'cellwire') {
          box.vt?.free();
          box.vt = vtLib.restore(p.snapshot, { scrollbackLines: 10_000 });
        }
        resolve();
        if (p.rest) onOutput(box, Buffer.from(p.rest));
        return;
      }
      onOutput(box, b);
    });
  });
}

function onOutput(box: Box, bytes: Buffer) {
  if (mode === 'cellwire') box.vt?.write(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  for (const c of box.clients) {
    if (mode === 'raw') send(c, new Uint8Array(bytes));
    else if (mode === 'viewport') schedulePush(box, c);
    else c.stream?.changed();
  }
}

/**
 * Screen and scrollback as escape sequences, read in parts: a scrollback over
 * 960 KiB fails a single `format` with too_large.
 */
async function readAllVt(box: Box): Promise<string> {
  type Part = { content?: string; id?: number; data?: string; eof?: boolean };
  const first = await rexClient.blockCall<Part>(box.sessionId, box.blockId, 'format', {
    format: 'vt',
    extra_cursor: true,
    extra_modes: true,
    max_bytes: 983040,
  });
  let text = first.content ?? '';
  let offset = Buffer.byteLength(text);
  while (first.id && first.eof === false) {
    const next = await rexClient.blockCall<Part>(box.sessionId, box.blockId, 'blob_read', { id: first.id, offset, max_bytes: 983040 });
    const d = next.data ?? '';
    if (!d) break;
    text += d;
    offset += Buffer.byteLength(d);
    if (next.eof) break;
  }
  return text;
}

// --- setup / teardown ----------------------------------------------------

async function waitForText(box: Box, needle: string, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await rexClient.blockCall<{ content?: string }>(box.sessionId, box.blockId, 'format', { format: 'text' }).catch(() => null);
    if (r?.content?.includes(needle)) return;
    await Bun.sleep(100);
  }
  throw new Error(`timed out waiting for ${needle}`);
}

async function setup(scenario: string, n: number, m: Mode) {
  await teardown();
  mode = m;
  const rec = path.join(here, 'rec', `${scenario}.rec`);
  const cmd = `exec bun ${path.join(here, 'replay.ts')} ${rec}\r`;
  const block = { block: { flavor: 'com.superlogical.terminal.shell', options: { cwd: here, initial_input: cmd } } };
  const created = await rexClient.call<{ session_id: string; initial_windows?: Array<{ block_ids: string[] }> }>('session.create', {
    label: `bench-${scenario}`,
    initial_windows: [{ layout: block }],
  });
  sessionId = created.session_id;
  const ids = [created.initial_windows?.[0]?.block_ids?.[0] as string];
  for (let i = 1; i < n; i++) {
    const w = await rexClient.call<{ block_ids?: string[] }>('session.new_window', { session_id: sessionId, layout: block, focus: false });
    ids.push(w.block_ids?.[0] as string);
  }
  await rexClient.attach(sessionId);
  await rexClient.call('session.own_block', { session_id: sessionId, block_ids: ids });
  boxes = ids.map((blockId) => ({ sessionId, blockId, ref: paneRefOf(sessionId, blockId), clients: new Set<Client>() }));
  for (const b of boxes) await rexClient.blockCall(sessionId, b.blockId, 'resize', { columns: COLS, rows: ROWS });
  for (const b of boxes) await waitForText(b, 'REPLAY-READY');
  for (const b of boxes) await openData(b);
  resetStats();
  return { sessionId, boxes: ids.length };
}

async function start() {
  for (const b of boxes) await rexClient.blockCall(sessionId, b.blockId, 'write', { data: 'g' });
}

async function teardown() {
  for (const b of boxes) {
    b.data?.close();
    for (const c of b.clients) {
      c.stream?.close();
      c.ws.close();
    }
    b.vt?.free();
  }
  boxes = [];
  if (sessionId) await rexClient.call('session.destroy', { session_id: sessionId }).catch(() => {});
  sessionId = '';
}

/**
 * What Rex says each box shows now, for checking the page against: the end
 * of `format text`, read from its tail so a long scrollback does not matter.
 */
async function truth() {
  type Part = { content?: string; id?: number; total?: number; data?: string };
  return Promise.all(
    boxes.map(async (b) => {
      const head = await rexClient
        .blockCall<Part>(b.sessionId, b.blockId, 'format', { format: 'text', max_bytes: 65536 })
        .catch(() => null);
      let text = head?.content ?? '';
      if (head?.id && head.total && head.total > Buffer.byteLength(text)) {
        const tail = await rexClient
          .blockCall<Part>(b.sessionId, b.blockId, 'blob_read', { id: head.id, offset: Math.max(0, head.total - 65536), max_bytes: 983040 })
          .catch(() => null);
        text = tail?.data ?? '';
      }
      const lines = text.replace(/\r\n/g, '\n').split('\n');
      return lines.slice(-ROWS).map((l) => l.replace(/\s+$/, '')).join('\n');
    }),
  );
}

// --- page bundle ----------------------------------------------------------

const bundle = await Bun.build({ entrypoints: [path.join(here, 'page/main.ts')], target: 'browser', minify: true });
if (!bundle.success) throw new Error(bundle.logs.join('\n'));
const mainJs = await bundle.outputs.find((o) => o.path.endsWith('.js'))?.text();
const css = bundle.outputs.find((o) => o.path.endsWith('.css'));
const mainCss = css ? await css.text() : '';

Bun.serve<WsData>({
  port,
  hostname: '127.0.0.1',
  async fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === '/ws') {
      const box = Number(url.searchParams.get('box'));
      if (server.upgrade(req, { data: { box, mode } })) return;
      return new Response('upgrade failed', { status: 400 });
    }
    if (url.pathname === '/') return new Response(Bun.file(path.join(here, 'page/index.html')));
    if (url.pathname === '/main.js') return new Response(mainJs, { headers: { 'content-type': 'text/javascript' } });
    if (url.pathname === '/main.css') return new Response(mainCss, { headers: { 'content-type': 'text/css' } });
    const json = (v: unknown) => Response.json(v ?? {});
    try {
      if (url.pathname === '/setup') {
        const b = (await req.json()) as { scenario: string; boxes: number; mode: Mode };
        return json(await setup(b.scenario, b.boxes, b.mode));
      }
      if (url.pathname === '/start') return json(await start());
      if (url.pathname === '/reset-stats') return json(resetStats());
      if (url.pathname === '/truth') return json(await truth());
      if (url.pathname === '/teardown') return json(await teardown());
      if (url.pathname === '/stats') {
        const cpu = process.cpuUsage(stats.cpu0);
        return json({
          bytes: stats.bytes,
          messages: stats.messages,
          rexReads: stats.reads,
          failedReads: stats.failedReads,
          seconds: (performance.now() - stats.t0) / 1000,
          serverCpuMs: (cpu.user + cpu.system) / 1000,
          rexCpuMs: rexPid ? cpuMs(rexPid) - stats.rex0 : null,
          serverRss: process.memoryUsage().rss,
          rexRss: rexPid ? rssBytes(rexPid) : null,
          vtWasmBytes: boxes.reduce((n, b) => n + (b.vt?.memoryBytes ?? 0), 0),
        });
      }
    } catch (err) {
      return new Response(String(err), { status: 500 });
    }
    return new Response('not found', { status: 404 });
  },
  websocket: {
    async open(ws) {
      const box = boxes[ws.data.box];
      if (!box) return ws.close();
      const c: Client = { ws, lastPushAt: 0 };
      ws.data.client = c;
      // One reader per box: a page that reconnects replaces the old one.
      for (const old of box.clients) {
        old.stream?.close();
        box.clients.delete(old);
      }
      box.clients.add(c);
      if (mode === 'viewport') {
        await pushViewport(box, c);
      } else if (mode === 'raw') {
        send(c, new TextEncoder().encode(await readAllVt(box)));
      } else if (box.vt) {
        c.stream = new CellwireStream(box.vt, (bytes) => send(c, bytes));
      }
    },
    message(ws, msg) {
      const c = ws.data.client;
      if (!c?.stream || typeof msg !== 'string') return;
      c.stream.handle(JSON.parse(msg) as ClientMessage);
    },
    close(ws) {
      const c = ws.data.client;
      if (!c) return;
      c.stream?.close();
      if (c.pushTimer) clearTimeout(c.pushTimer);
      boxes[ws.data.box]?.clients.delete(c);
    },
  },
});
console.log(`bench server on http://127.0.0.1:${port}`);
