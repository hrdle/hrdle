// Measures what a page costs to show terminals, in a real Chromium on this
// machine's GPU, against a Rex server and a Hrdle backend of the bench's own
// (never the user's). Each case plays one scenario in N panes of one session
// and reads the page, the browser's processes, the backend and Rex.
//
//   bun scripts/bench-terminal/browser.ts --base ../bench-base --label run1
//   bun scripts/bench-terminal/browser.ts --only claude --panes 1,4 --modes xterm,cells
//
// Modes: base-xterm (the --base checkout), xterm, cells (WebGPU, deflate),
// cells-webgl, cells-nodeflate, cells-2d (WebGPU hidden from the page). Both checkouts
// need `vite build` run in their frontend first: the backend serves dist/.
// Writes scripts/bench-terminal/results/browser-<label>.json and a
// screenshot of each case's last screen beside it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { type Subprocess, spawn } from 'bun';
import { envVar, IDENTITY } from '../../shared/identity';
import { chromium } from '../../frontend/node_modules/@playwright/test';
import { instrument } from './page-probe';

const here = import.meta.dir;
const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const branch = path.resolve(here, '..', '..');
const base = path.resolve(opt('base', path.join(branch, '..', 'bench-base')));
const label = opt('label', 'run');
const only = opt('only', '');
const panesFilter = opt('panes', '');
const modes = opt('modes', 'base-xterm,xterm,cells,cells-nodeflate,cells-2d').split(',');
const port = Number(opt('port', '7797'));
const workDir = opt('dir', path.join(here, '.run'));
/** Writes a CPU profile of the page for each case beside the results. */
const profile = args.includes('--profile');
/** Writes a CPU profile of the backend for each case beside the results. */
const backendProfile = args.includes('--backend-profile');

interface Mode { checkout: string; renderer: 'xterm' | 'cells'; deflate: boolean; gpu: boolean; engine?: 'webgpu' | 'webgl' | 'canvas2d' }
const MODES: Record<string, Mode> = {
  'base-xterm': { checkout: base, renderer: 'xterm', deflate: true, gpu: true },
  xterm: { checkout: branch, renderer: 'xterm', deflate: true, gpu: true },
  cells: { checkout: branch, renderer: 'cells', deflate: true, gpu: true, engine: 'webgpu' },
  'cells-webgl': { checkout: branch, renderer: 'cells', deflate: true, gpu: true, engine: 'webgl' },
  'cells-nodeflate': { checkout: branch, renderer: 'cells', deflate: false, gpu: true },
  'cells-2d': { checkout: branch, renderer: 'cells', deflate: true, gpu: false, engine: 'canvas2d' },
};

/** How long each scenario plays, in ms. */
const DURATION: Record<string, number> = { bulk: 8000, fullscreen: 10500, htop: 14500, claude: 21000, cjk: 12500 };

/** Page size and font per pane count, so a pane stays a usable size. */
const LAYOUT: Record<number, { cols: number; rows: number; width: number; height: number; font: number }> = {
  1: { cols: 1, rows: 1, width: 1280, height: 800, font: 14 },
  4: { cols: 2, rows: 2, width: 1600, height: 1000, font: 12 },
  16: { cols: 4, rows: 4, width: 2560, height: 1440, font: 9 },
  32: { cols: 8, rows: 4, width: 2560, height: 1440, font: 8 },
};

const CASES = [
  ['bulk', 1], ['fullscreen', 1], ['htop', 1], ['claude', 1], ['cjk', 1],
  ['claude', 4], ['fullscreen', 4],
  ['claude', 16], ['fullscreen', 16], ['htop', 16],
  ['claude', 32], ['htop', 32],
]
  .map(([scenario, panes]) => ({ scenario: scenario as string, panes: panes as number }))
  .filter((c) => !only || only.split(',').includes(c.scenario))
  .filter((c) => !panesFilter || panesFilter.split(',').map(Number).includes(c.panes));

const PATH = `${process.env.HOME}/.bun/bin:${process.env.HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin`;
const cleanEnv = (extra: Record<string, string>) => ({
  HOME: process.env.HOME ?? '',
  PATH,
  LANG: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  SHELL: '/bin/bash',
  ...extra,
});

function cpuMs(pid: number): number {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
    return ((Number(f[11]) + Number(f[12])) * 1000) / 100;
  } catch {
    return 0;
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

/** Every process under this one whose command line is Chromium's, GPU process included. */
function browserPids(): number[] {
  const kids = new Map<number, number[]>();
  for (const p of readdirSync('/proc')) {
    if (!/^\d+$/.test(p)) continue;
    try {
      const st = readFileSync(`/proc/${p}/stat`, 'utf8');
      const ppid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]);
      kids.set(ppid, [...(kids.get(ppid) ?? []), Number(p)]);
    } catch {}
  }
  const out: number[] = [];
  const walk = (p: number) => {
    for (const k of kids.get(p) ?? []) {
      try {
        if (readFileSync(`/proc/${k}/cmdline`, 'utf8').includes('chrom')) out.push(k);
      } catch {}
      walk(k);
    }
  };
  walk(process.pid);
  return out;
}

const quantile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

// --- Rex, Hrdle and a byte-counting proxy ------------------------------------

async function startRex(dir: string) {
  mkdirSync(path.join(dir, 'state'), { recursive: true });
  const config = path.join(dir, 'init.lua');
  writeFileSync(config, '-- bench\n');
  const socket = path.join(dir, 'rex.sock');
  if (Buffer.byteLength(socket) > 107) throw new Error(`socket path too long (${socket}): use a shorter --dir`);
  const env = cleanEnv({ XDG_RUNTIME_DIR: dir });
  const proc: Subprocess = spawn(
    ['rex', '--autostart=false', 'server', 'run', '--listen', `unix://${socket}`, '--state-dir', path.join(dir, 'state'), '--config', config],
    { env, stdout: 'ignore', stderr: Bun.file(path.join(dir, 'rex.log')) },
  );
  for (let i = 0; i < 100 && !(await Bun.file(socket).exists()); i++) await Bun.sleep(100);
  return {
    socket,
    pid: proc.pid,
    async stop() {
      try {
        execFileSync('rex', ['--autostart=false', '-S', `unix://${socket}`, 'server', 'stop'], { env });
      } catch {}
      await Promise.race([proc.exited, Bun.sleep(3000)]);
      if (proc.exitCode === null) proc.kill();
    },
  };
}

async function startHrdle(mode: Mode, dir: string, rexSocket: string) {
  const home = path.join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const prof = backendProfile ? [`--inspect=127.0.0.1:${port + 20}/bench`] : [];
  const proc = spawn(['bun', ...prof, 'src/index.ts', '-p', String(port)], {
    cwd: path.join(mode.checkout, 'backend'),
    env: cleanEnv({
      HOME: home,
      REX_SOCKET: rexSocket,
      [IDENTITY.dataDirEnv]: path.join(dir, 'data'),
      [envVar('MAIN')]: '0',
      [envVar('WS_DEFLATE')]: mode.deflate ? '1' : '0',
    }),
    stdout: Bun.file(path.join(dir, 'hrdle.log')),
    stderr: Bun.file(path.join(dir, 'hrdle.err')),
  });
  const origin = `https://127.0.0.1:${port}`;
  const api = async <T>(p: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(origin + p, { ...init, headers: { 'content-type': 'application/json' }, tls: { rejectUnauthorized: false } } as RequestInit);
    if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`);
    return res.json() as Promise<T>;
  };
  for (let i = 0; i < 150; i++) {
    if (await api('/health').then(() => true, () => false)) break;
    await Bun.sleep(200);
  }
  return { proc, api };
}

/** Counts the bytes the server sends the browser: TLS records, so what a phone's radio would carry. */
function startProxy(listen: number, target: number) {
  const traffic = { down: 0, up: 0 };
  const server = net.createServer((c) => {
    const u = net.connect(target, '127.0.0.1');
    c.on('data', (d) => (traffic.up += d.length));
    u.on('data', (d) => (traffic.down += d.length));
    c.pipe(u);
    u.pipe(c);
    const end = () => {
      c.destroy();
      u.destroy();
    };
    for (const s of [c, u]) {
      s.on('error', end);
      s.on('close', end);
    }
  });
  server.listen(listen, '127.0.0.1');
  return { traffic, close: () => server.close() };
}

/** Samples the backend through Bun's inspector, as the hrdle-profile skill does for the service. */
async function startBackendProfile(url: string): Promise<() => Promise<unknown>> {
  const ws = new WebSocket(url);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const pending = new Map<number, (v: unknown) => void>();
  let complete: ((v: unknown) => void) | null = null;
  const completed = new Promise((r) => (complete = r));
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)?.(m.result);
      pending.delete(m.id);
    } else if (m.method === 'ScriptProfiler.trackingComplete') complete?.(m.params);
  };
  const call = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<{ samples?: unknown } | undefined>((r) => {
      pending.set(++id, r as (v: unknown) => void);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await call('ScriptProfiler.startTracking', { includeSamples: true });
  return async () => {
    const stop = await call('ScriptProfiler.stopTracking');
    const ev = (await Promise.race([completed, Bun.sleep(5000).then(() => null)])) as { samples?: unknown } | null;
    ws.close();
    return ev?.samples ?? stop?.samples;
  };
}

// --- One case ----------------------------------------------------------------

async function splitInto(api: <T>(p: string, i?: RequestInit) => Promise<T>, sessionId: string, cols: number, rows: number) {
  type Listed = { id: string; blocks?: Array<{ blockId: string }> };
  const blocks = async () => {
    const l = await api<Listed[] | { sessions: Listed[] }>('/api/sessions');
    const s = (Array.isArray(l) ? l : l.sessions).find((x) => x.id === sessionId);
    return (s?.blocks ?? []).map((b) => b.blockId);
  };
  // Splitting every pane once per round keeps them equal: each split halves one.
  const round = async (ids: string[], direction: 'h' | 'v') => {
    for (const id of ids) {
      await api(`/api/sessions/${sessionId}/blocks/${id}/split`, { method: 'POST', body: JSON.stringify({ direction }) });
    }
  };
  for (let c = 1; c < cols; c *= 2) await round(await blocks(), 'h');
  for (let r = 1; r < rows; r *= 2) await round(await blocks(), 'v');
  return blocks();
}

async function runCase(name: string, mode: Mode, scenario: string, panes: number, browser: Awaited<ReturnType<typeof chromium.launch>>) {
  const dir = path.join(workDir, String(Date.now() % 100000));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const rex = await startRex(dir);
  const hrdle = await startHrdle(mode, dir, rex.socket);
  const proxyPort = port + 10;
  const proxy = startProxy(proxyPort, port);
  const layout = LAYOUT[panes];
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: layout.width, height: layout.height } })).newPage();
  try {
    const created = await hrdle.api<{ id: string }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ name: 't-bench', agent: 'shell', workingDir: dir }),
    });
    const sessionId = created.id;
    const blocks = await splitInto(hrdle.api, sessionId, layout.cols, layout.rows);
    if (blocks.length !== panes) throw new Error(`expected ${panes} panes, got ${blocks.length}`);

    const prefix = IDENTITY.storagePrefix;
    await page.addInitScript(
      ({ prefix, renderer, font, sessionId, gpu }) => {
        localStorage.setItem(`${prefix}onboarding-completed`, 'true');
        localStorage.setItem(`${prefix}onboarding-sessionlist-completed`, 'true');
        localStorage.setItem(`${prefix}terminal-renderer`, renderer);
        localStorage.setItem(`${prefix}terminal-font-size-${sessionId}`, String(font));
        if (!gpu) Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined });
      },
      { prefix, renderer: mode.renderer, font: layout.font, sessionId, gpu: mode.gpu },
    );
    await page.addInitScript(instrument);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    let renderer = mode.renderer === 'cells' ? 'unknown' : 'xterm';
    page.on('console', (m) => {
      if (m.text().startsWith('[cellwire] renderer: ')) renderer = m.text().slice('[cellwire] renderer: '.length);
    });
    const engine = mode.engine ? `&cellgl=${mode.engine}` : '';
    await page.goto(`https://127.0.0.1:${proxyPort}/?workspace=${encodeURIComponent(sessionId)}${engine}`);
    await page.waitForTimeout(4000);

    const input = (b: string, data: string) =>
      hrdle.api(`/api/sessions/${sessionId}/blocks/${b}/input`, { method: 'POST', body: JSON.stringify({ data }) });
    for (const b of blocks) await input(b, `bun ${path.join(here, 'play.ts')} ${scenario}\r`);
    const readyBy = Date.now() + 60_000;
    for (const b of blocks) {
      for (;;) {
        const v = await hrdle.api<{ lines?: string[]; viewport?: { lines: string[] } }>(`/api/sessions/${sessionId}/blocks/${b}/viewport?lines=500`);
        const lines = v.lines ?? v.viewport?.lines ?? [];
        if (lines.some((l) => l.includes('REPLAY-READY'))) break;
        if (Date.now() > readyBy) throw new Error('panes never became ready');
        await Bun.sleep(200);
      }
    }
    // Start from a quiet machine: whatever start-up still does is not the case's.
    for (let i = 0; i < 30; i++) {
      const pids = browserPids();
      const before = cpuMs(hrdle.proc.pid) + pids.reduce((s, p) => s + cpuMs(p), 0);
      await Bun.sleep(1000);
      if (cpuMs(hrdle.proc.pid) + pids.reduce((s, p) => s + cpuMs(p), 0) - before < 80) break;
    }

    await page.evaluate(() => (window as unknown as { __bb: { reset(): void } }).__bb.reset());
    const perf = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    const perf0 = await perf();
    const pids0 = browserPids();
    const cpu0 = { browser: pids0.reduce((s, p) => s + cpuMs(p), 0), hrdle: cpuMs(hrdle.proc.pid), rex: cpuMs(rex.pid) };
    const down0 = proxy.traffic.down;
    const rss: number[] = [];
    const sampler = setInterval(() => rss.push(browserPids().reduce((s, p) => s + rssBytes(p), 0)), 500);
    if (profile) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
      await cdp.send('Profiler.start');
    }
    const backendSampler = backendProfile ? await startBackendProfile(`ws://127.0.0.1:${port + 20}/bench`) : null;
    const t0 = performance.now();
    await Promise.all(blocks.map((b) => input(b, 'x')));
    await Bun.sleep(DURATION[scenario] + 2000);
    const secs = (performance.now() - t0) / 1000;
    if (backendSampler) {
      const dir = path.join(here, 'results', 'backend-prof');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, `${label}-${name}-${scenario}-${panes}.json`), JSON.stringify(await backendSampler()));
    }
    if (profile) {
      const { profile: p } = await cdp.send('Profiler.stop');
      writeFileSync(path.join(here, 'results', `${label}-${name}-${scenario}-${panes}.cpuprofile`), JSON.stringify(p));
    }
    clearInterval(sampler);
    const m = await page.evaluate(() =>
      (window as unknown as { __bb: { metrics(): { bytes: number; msgs: number; intervals: number[]; perFrame: number[]; fontLoads: number } } }).__bb.metrics(),
    );
    const perf1 = await perf();
    const pids1 = browserPids();
    const cpu = {
      browser: pids1.reduce((s, p) => s + cpuMs(p), 0) - cpu0.browser,
      hrdle: cpuMs(hrdle.proc.pid) - cpu0.hrdle,
      rex: cpuMs(rex.pid) - cpu0.rex,
    };
    const wireDown = proxy.traffic.down - down0;
    mkdirSync(path.join(here, 'results', 'shots'), { recursive: true });
    await page.screenshot({ path: path.join(here, 'results', 'shots', `${label}-${name}-${scenario}-${panes}.png`) });

    const vsync = quantile(m.intervals, 0.5) || 16.7;
    const dropped = m.intervals.reduce((s, i) => s + Math.max(0, Math.round(i / vsync) - 1), 0);
    const busy = m.perFrame.filter((x) => x > 0.05);

    // Reconnect: what a dropped connection costs to show every pane again.
    const downR = proxy.traffic.down;
    await page.evaluate(() => (window as unknown as { __bb: { drop(): void } }).__bb.drop());
    let reconnect: { ms: number; bytes: number } | null = null;
    for (let i = 0; i < 300 && !reconnect; i++) {
      await Bun.sleep(100);
      reconnect = await page.evaluate(
        (n) => (window as unknown as { __bb: { firstFrames(n: number): { ms: number; bytes: number } | null } }).__bb.firstFrames(n),
        panes,
      );
    }
    await Bun.sleep(500);
    const reconnectWire = proxy.traffic.down - downR;

    return {
      renderer,
      fontLoads: m.fontLoads,
      seconds: secs,
      wireKiBs: wireDown / secs / 1024,
      wsKiBs: m.bytes / secs / 1024,
      wsMsgs: m.msgs / secs,
      frameWorkP50: quantile(busy, 0.5),
      frameWorkP95: quantile(busy, 0.95),
      frameWorkMax: Math.max(0, ...busy),
      frames: m.intervals.length,
      dropped,
      droppedPct: (dropped / Math.max(1, m.intervals.length + dropped)) * 100,
      mainThreadPct: (((perf1.TaskDuration ?? 0) - (perf0.TaskDuration ?? 0)) / secs) * 100,
      browserCpuPct: (cpu.browser / 1000 / secs) * 100,
      browserRssMB: Math.max(0, ...rss) / 1048576,
      jsHeapMB: (perf1.JSHeapUsedSize ?? 0) / 1048576,
      hrdleCpuPct: (cpu.hrdle / 1000 / secs) * 100,
      hrdleRssMB: rssBytes(hrdle.proc.pid) / 1048576,
      rexCpuPct: (cpu.rex / 1000 / secs) * 100,
      reconnectMs: reconnect?.ms ?? null,
      reconnectWireKiB: reconnectWire / 1024,
    };
  } finally {
    await page.context().close();
    proxy.close();
    hrdle.proc.kill();
    await Promise.race([hrdle.proc.exited, Bun.sleep(3000)]);
    await rex.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

const browser = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'],
});
const commit = (dir: string) => execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD']).toString().trim();
const results: Array<Record<string, unknown>> = [];
const out = path.join(here, 'results', `browser-${label}.json`);
mkdirSync(path.dirname(out), { recursive: true });
try {
  for (const c of CASES) {
    for (const name of modes) {
      const mode = MODES[name];
      if (!mode) throw new Error(`unknown mode ${name}`);
      process.stdout.write(`${c.scenario} x${c.panes} ${name} ... `);
      try {
        const r = await runCase(name, mode, c.scenario, c.panes, browser);
        results.push({ ...c, mode: name, ...r });
        console.log(
          `${r.renderer}: wire ${r.wireKiBs.toFixed(0)} KiB/s, frame work p95 ${r.frameWorkP95.toFixed(1)}ms, dropped ${r.droppedPct.toFixed(1)}%, browser CPU ${r.browserCpuPct.toFixed(0)}%, hrdle CPU ${r.hrdleCpuPct.toFixed(0)}%, reconnect ${r.reconnectMs?.toFixed(0)}ms/${r.reconnectWireKiB.toFixed(0)}KiB`,
        );
      } catch (err) {
        console.log(`failed: ${(err as Error).message}`);
        results.push({ ...c, mode: name, error: (err as Error).message });
      }
      writeFileSync(out, JSON.stringify({ label, base: commit(base), branch: commit(branch), at: new Date().toISOString(), results }, null, 2));
    }
  }
} finally {
  await browser.close();
}
console.log(`wrote ${out}`);
process.exit(0);
