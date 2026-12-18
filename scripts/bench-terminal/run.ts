// Measures how a Hrdle checkout serves terminal screens, against a Rex server
// of its own (never the user's). Every case starts a fresh Rex, a counting
// proxy in front of its socket, and the checkout's backend, then plays the
// same scenario in N blocks and reads what reaches a /ws/mux client.
//
//   bun scripts/bench-terminal/run.ts --checkout <repo root> --label main
//   bun scripts/bench-terminal/run.ts --checkout . --label branch --only claude --repeat 3
//
// Writes scripts/bench-terminal/results/<label>.json; compare.ts turns two of
// them into a table.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { type Subprocess, spawn } from 'bun';
import { envVar, IDENTITY } from '../../shared/identity';

const here = import.meta.dir;
const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const checkout = path.resolve(opt('checkout', path.join(here, '..', '..')));
const label = opt('label', 'run');
const only = opt('only', '');
const repeat = Number(opt('repeat', '1'));
const port = Number(opt('port', '7795'));

const COLS = 120;
const ROWS = 36;

/** How long each scenario plays, in ms. */
const DURATION: Record<string, number> = { bulk: 8000, fullscreen: 10500, htop: 14500, claude: 21000, cjk: 12500 };

const CASES = [
  ['bulk', 1], ['fullscreen', 1], ['htop', 1], ['claude', 1], ['cjk', 1],
  ['fullscreen', 4], ['claude', 4],
  ['claude', 16], ['htop', 16], ['fullscreen', 16],
  ['claude', 32], ['htop', 32],
]
  .map(([scenario, boxes]) => ({ scenario: scenario as string, boxes: boxes as number }))
  .filter((c) => !only || only.split(',').includes(c.scenario));

const PATH = `${process.env.HOME}/.bun/bin:${process.env.HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin`;
const cleanEnv = (extra: Record<string, string>) => ({
  HOME: process.env.HOME ?? '',
  PATH,
  LANG: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  SHELL: '/bin/bash',
  ...extra,
});

function procStat(pid: number): { cpuMs: number } {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
    return { cpuMs: ((Number(f[11]) + Number(f[12])) * 1000) / 100 };
  } catch {
    return { cpuMs: 0 };
  }
}

function rssBytes(pid: number): number {
  try {
    const m = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m ? Number(m[1]) * 1024 : 0;
  } catch {
    return 0;
  }
}

const quantile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const median = (xs: number[]) => quantile(xs, 0.5);

const stripAnsi = (s: string) =>
  s.replace(/\x1b\[[0-9;?<>=:]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]|\x1b[=>78]/g, '');

// --- Rex --------------------------------------------------------------------

interface Rex {
  socket: string;
  pid: number;
  call<T>(method: string, params: Record<string, unknown>): T;
  stop(): Promise<void>;
}

async function startRex(dir: string): Promise<Rex> {
  mkdirSync(path.join(dir, 'state'), { recursive: true });
  const config = path.join(dir, 'init.lua');
  writeFileSync(config, '-- bench\n');
  const socket = path.join(dir, 'rex.sock');
  // sun_path holds 108 bytes; past that Rex fails to bind and says only "invalid argument".
  if (Buffer.byteLength(socket) > 107) throw new Error(`socket path too long (${socket}): use a shorter --label`);
  const env = cleanEnv({ XDG_RUNTIME_DIR: dir });
  const proc: Subprocess = spawn(
    ['rex', '--autostart=false', 'server', 'run', '--listen', `unix://${socket}`, '--state-dir', path.join(dir, 'state'), '--config', config],
    { env, stdout: 'ignore', stderr: Bun.file(path.join(dir, 'rex.log')) },
  );
  for (let i = 0; i < 100 && !(await Bun.file(socket).exists()); i++) await Bun.sleep(100);
  const cli = (...a: string[]) => execFileSync('rex', ['--autostart=false', '-S', `unix://${socket}`, ...a], { env, maxBuffer: 64 << 20 }).toString();
  return {
    socket,
    pid: proc.pid,
    call: (method, params) => JSON.parse(cli('api', 'call', method, JSON.stringify(params))),
    async stop() {
      try { cli('server', 'stop'); } catch {}
      await Promise.race([proc.exited, Bun.sleep(3000)]);
      if (proc.exitCode === null) proc.kill();
    },
  };
}

/**
 * The text of a block's visible rows, read from Rex directly (not through the
 * proxy). VT rather than text: text drops the empty rows at the foot of the
 * screen, the cursor's own among them.
 */
function rexScreen(rex: Rex, sessionId: string, blockId: string): string[] {
  const at = (method: string, a: Record<string, unknown>) =>
    rex.call<Record<string, unknown>>('block.method', { session_id: sessionId, block_id: blockId, method, args: a });
  const first = at('format', { format: 'vt', max_bytes: 983040 }) as { content?: string; id?: number; total?: number };
  let text = first.content ?? '';
  if (first.id) {
    text = '';
    let offset = Math.max(0, (first.total ?? 0) - 983040);
    for (;;) {
      const p = at('blob_read', { id: first.id, offset, max_bytes: 983040 }) as { data?: string; eof?: boolean };
      text += p.data ?? '';
      offset += Buffer.byteLength(p.data ?? '');
      if (p.eof || !p.data) break;
    }
  }
  const rows = (at('size', {}) as { rows?: number }).rows ?? ROWS;
  return text.replace(/\r\n/g, '\n').split('\n').slice(-rows).map((l) => stripAnsi(l).trimEnd());
}

// --- Counting proxy ---------------------------------------------------------

interface Traffic { conns: number; up: number; down: number }

function startProxy(listen: string, target: string) {
  const traffic: Record<'control' | 'data', Traffic> = {
    control: { conns: 0, up: 0, down: 0 },
    data: { conns: 0, up: 0, down: 0 },
  };
  const server = net.createServer((c) => {
    const u = net.connect(target);
    let kind: 'control' | 'data' | null = null;
    c.on('data', (d) => {
      if (!kind) {
        kind = d.toString('latin1').includes('/api/data') ? 'data' : 'control';
        traffic[kind].conns++;
      }
      traffic[kind].up += d.length;
    });
    u.on('data', (d) => { traffic[kind ?? 'control'].down += d.length; });
    c.pipe(u);
    u.pipe(c);
    const end = () => { c.destroy(); u.destroy(); };
    for (const s of [c, u]) { s.on('error', end); s.on('close', end); }
  });
  server.listen(listen);
  return { traffic, close: () => server.close() };
}

// --- Hrdle ------------------------------------------------------------------

async function startHrdle(dir: string, rexSocket: string) {
  // A home of its own: at start the server reads every agent's history under
  // the real one, which is many seconds of CPU and differs from day to day.
  const home = path.join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const proc = spawn(['bun', 'run', 'src/index.ts', '-p', String(port)], {
    cwd: path.join(checkout, 'backend'),
    env: cleanEnv({ HOME: home, REX_SOCKET: rexSocket, [IDENTITY.dataDirEnv]: path.join(dir, 'data'), [envVar('MAIN')]: '0' }),
    stdout: Bun.file(path.join(dir, 'hrdle.log')),
    stderr: Bun.file(path.join(dir, 'hrdle.err')),
  });
  const base = `https://127.0.0.1:${port}`;
  const api = async <T>(p: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(base + p, { ...init, headers: { 'content-type': 'application/json' }, tls: { rejectUnauthorized: false } } as RequestInit);
    if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`);
    return res.json() as Promise<T>;
  };
  for (let i = 0; i < 150; i++) {
    if (await api('/health').then(() => true, () => false)) break;
    await Bun.sleep(200);
  }
  return { proc, base, api };
}

// --- One case ---------------------------------------------------------------

interface Viewport { blockId: string; offset: number; lines: string[] }

async function runCase(scenario: string, boxes: number, rep: number) {
  const dir = path.join(here, '.run', `${label}-${scenario}-${boxes}-${rep}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const rex = await startRex(dir);
  const proxy = startProxy(path.join(dir, 'proxy.sock'), rex.socket);
  const hrdle = await startHrdle(dir, path.join(dir, 'proxy.sock'));
  try {
    const names = [...Array.from({ length: boxes }, (_, i) => `t-bench-${i}`), 't-bench-ticker'];
    for (const name of names) {
      await hrdle.api('/api/sessions', { method: 'POST', body: JSON.stringify({ name, agent: 'shell', workingDir: dir }) });
    }
    type Listed = { id: string; name: string; blocks?: Array<{ blockId: string }> };
    const listed = await hrdle.api<Listed[] | { sessions: Listed[] }>('/api/sessions');
    const list = Array.isArray(listed) ? listed : listed.sessions;
    const targets = names.map((name) => {
      const s = list.find((x) => x.name === name);
      if (!s?.blocks?.[0]) throw new Error(`no block for ${name}`);
      return { name, sessionId: s.id, blockId: s.blocks[0].blockId, ticker: name.endsWith('ticker') };
    });

    const ws = new WebSocket(`${hrdle.base.replace('https', 'wss')}/ws/mux`, { tls: { rejectUnauthorized: false } } as unknown as string[]);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    const last = new Map<string, Viewport>();
    const waiters: Array<(v: Viewport) => boolean> = [];
    let measuring = false;
    let t0 = 0;
    const wire = { msgs: 0, bytes: 0 };
    const tickLatency: number[] = [];
    const seenTicks = new Set<number>();
    ws.onmessage = (ev) => {
      const raw = String(ev.data);
      const m = JSON.parse(raw);
      if (m.type !== 'viewport') return;
      const v = m.viewport as Viewport;
      last.set(v.blockId, v);
      if (measuring) {
        wire.msgs++;
        wire.bytes += Buffer.byteLength(raw);
        const t = targets.find((x) => x.blockId === v.blockId);
        if (t?.ticker && v.offset === 0) {
          const now = Date.now();
          for (const line of v.lines) {
            const tick = /TICK (\d{13})/.exec(stripAnsi(line));
            if (!tick) continue;
            const at = Number(tick[1]);
            if (at < t0 || seenTicks.has(at)) continue;
            seenTicks.add(at);
            tickLatency.push(now - at);
          }
        }
      }
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i](v)) waiters.splice(i, 1);
    };
    const send = (o: object) => ws.send(JSON.stringify(o));
    const input = (t: (typeof targets)[number], s: string) =>
      send({ type: 'input', sessionId: t.sessionId, blockId: t.blockId, data: Buffer.from(s).toString('base64') });

    const subscribed = new Set<string>();
    const onSubscribed = (ev: MessageEvent) => {
      const m = JSON.parse(String(ev.data));
      if (m.type === 'subscribed') subscribed.add(m.sessionId);
    };
    ws.addEventListener('message', onSubscribed);
    for (const t of targets) send({ type: 'subscribe', sessionId: t.sessionId });
    for (let i = 0; i < 100 && subscribed.size < targets.length; i++) await Bun.sleep(100);
    ws.removeEventListener('message', onSubscribed);
    for (const t of targets) send({ type: 'resize', sessionId: t.sessionId, cols: COLS, rows: ROWS, active: true });
    await Bun.sleep(1500);
    for (const t of targets) input(t, `bun ${path.join(here, 'play.ts')} ${t.ticker ? 'ticker' : scenario}\r`);
    const readyBy = Date.now() + 60_000;
    while (!targets.every((t) => last.get(t.blockId)?.lines.some((l) => l.includes('REPLAY-READY')))) {
      if (Date.now() > readyBy) throw new Error('blocks never became ready');
      await Bun.sleep(200);
    }
    // Measure from a quiet server: whatever it still does after starting is not the case's.
    for (let i = 0; i < 60; i++) {
      const before = procStat(hrdle.proc.pid).cpuMs;
      await Bun.sleep(1000);
      if (procStat(hrdle.proc.pid).cpuMs - before < 50) break;
    }

    const rss: number[] = [];
    const sampler = setInterval(() => rss.push(rssBytes(hrdle.proc.pid)), 250);
    const cpu0 = { rex: procStat(rex.pid).cpuMs, hrdle: procStat(hrdle.proc.pid).cpuMs };
    const proxy0 = structuredClone(proxy.traffic);
    t0 = Date.now();
    measuring = true;
    for (const t of targets) input(t, 'x');
    const window = DURATION[scenario] + 2000;
    await Bun.sleep(window);
    measuring = false;
    clearInterval(sampler);
    const secs = window / 1000;
    const cpu = (pid: number, before: number) => ((procStat(pid).cpuMs - before) / window) * 100;
    const delta = (k: 'control' | 'data', f: 'up' | 'down') => (proxy.traffic[k][f] - proxy0[k][f]) / secs;

    // The last screen each block was sent, against Rex's own text of it.
    let match = 0;
    for (const t of targets.filter((x) => !x.ticker)) {
      const got = (last.get(t.blockId)?.lines ?? []).map((l) => stripAnsi(l).trimEnd());
      const want = rexScreen(rex, t.sessionId, t.blockId);
      if (JSON.stringify(got.slice(-want.length)) === JSON.stringify(want)) match++;
      else if (process.env.BENCH_DEBUG) {
        const g = got.slice(-want.length);
        const i = want.findIndex((w, k) => w !== g[k]);
        console.log(`mismatch ${t.name} rows got=${got.length} want=${want.length} first diff at ${i}`);
        console.log('  got tail ', JSON.stringify(got.slice(-3)));
        console.log('  want tail', JSON.stringify(want.slice(-3)));
      }
    }

    // Scrolling: how long a request for rows above the screen takes to answer.
    const scrollMs: number[] = [];
    const first = targets[0];
    for (const offset of [100, 300, 600, 900]) {
      const asked = performance.now();
      const got = new Promise<void>((r) => waiters.push((v) => v.blockId === first.blockId && v.offset !== 0 && (r(), true)));
      send({ type: 'request-viewport', sessionId: first.sessionId, blockId: first.blockId, offset });
      // A screen with no history (an alternate screen) is answered at offset
      // 0, which this does not wait for: such a case has no scroll time.
      const answered = await Promise.race([got.then(() => true), Bun.sleep(5000).then(() => false)]);
      if (answered) scrollMs.push(performance.now() - asked);
    }

    ws.close();
    return {
      rexCpu: cpu(rex.pid, cpu0.rex),
      hrdleCpu: cpu(hrdle.proc.pid, cpu0.hrdle),
      hrdleRssMB: Math.max(0, ...rss) / 1048576,
      rexControlKiBs: delta('control', 'down') / 1024,
      rexDataKiBs: delta('data', 'down') / 1024,
      wireKiBs: wire.bytes / secs / 1024,
      wireMsgs: wire.msgs / secs,
      latencyP50: median(tickLatency),
      latencyP95: quantile(tickLatency, 0.95),
      ticks: tickLatency.length,
      scrollMs: scrollMs.length > 0 ? median(scrollMs) : null,
      match: `${match}/${boxes}`,
    };
  } finally {
    hrdle.proc.kill();
    await Promise.race([hrdle.proc.exited, Bun.sleep(3000)]);
    proxy.close();
    await rex.stop();
    rmSync(path.join(dir, 'state'), { recursive: true, force: true });
  }
}

const commit = execFileSync('git', ['-C', checkout, 'rev-parse', '--short', 'HEAD']).toString().trim();
const results: Array<{ scenario: string; boxes: number; runs: Array<Awaited<ReturnType<typeof runCase>>> }> = [];
for (const c of CASES) {
  const runs: Array<Awaited<ReturnType<typeof runCase>>> = [];
  for (let rep = 0; rep < repeat; rep++) {
    const r = await runCase(c.scenario, c.boxes, rep);
    console.log(`${label} ${c.scenario} x${c.boxes} #${rep}: ${JSON.stringify(r)}`);
    runs.push(r);
  }
  results.push({ ...c, runs });
}
mkdirSync(path.join(here, 'results'), { recursive: true });
const out = path.join(here, 'results', `${label}.json`);
writeFileSync(out, JSON.stringify({ label, commit, at: new Date().toISOString(), cols: COLS, rows: ROWS, results }, null, 2));
console.log(`wrote ${out}`);
process.exit(0);
