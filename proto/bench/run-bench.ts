// Runs every case and writes results/<timestamp>.json and RESULTS.md.
//
//   bun run-bench.ts                       all cases
//   bun run-bench.ts --only claude          scenarios whose name matches
//   bun run-bench.ts --modes cellwire,raw   a subset of modes
//   bun run-bench.ts --repeat 3             each case this many times (medians reported)
//
// Starts its own Rex server (never the user's), its own bench server and a
// headless Chromium on the machine's GPU (Vulkan), and stops all three.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { spawn } from 'bun';
import { chromium } from 'playwright-core';
import { cpuMs, rssBytes, startRex } from './rexenv';

const here = import.meta.dir;
const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const only = opt('only', '');
const modes = opt('modes', 'viewport,raw,cellwire').split(',');
const repeat = Number(opt('repeat', '1'));
const port = Number(opt('port', '7791'));

interface Case {
  scenario: string;
  boxes: number;
  font: number;
}

const CASES: Case[] = [
  { scenario: 'bulk', boxes: 1, font: 14 },
  { scenario: 'fullscreen', boxes: 1, font: 14 },
  { scenario: 'htop', boxes: 1, font: 14 },
  { scenario: 'claude', boxes: 1, font: 14 },
  { scenario: 'cjk', boxes: 1, font: 14 },
  { scenario: 'claude', boxes: 16, font: 7 },
  { scenario: 'htop', boxes: 16, font: 7 },
  { scenario: 'fullscreen', boxes: 16, font: 7 },
  { scenario: 'htop', boxes: 32, font: 7 },
].filter((c) => !only || c.scenario.includes(only));

function recDuration(scenario: string): number {
  const d = readFileSync(path.join(here, 'rec', `${scenario}.rec`));
  let last = 0;
  for (let i = 0; i < d.length; ) {
    last = d.readDoubleLE(i);
    i += 12 + d.readUInt32LE(i + 8);
  }
  return last;
}

/** Every process under the browser, GPU process included. */
function tree(root: number): number[] {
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
    out.push(p);
    for (const k of kids.get(p) ?? []) walk(k);
  };
  walk(root);
  return out;
}

const browserCpu = (pids: number[]) => pids.reduce((s, p) => s + cpuMs(p), 0);
const browserRss = (pids: number[]) => pids.reduce((s, p) => s + rssBytes(p), 0);

// The two large recordings are kept compressed.
for (const f of readdirSync(path.join(here, 'rec'))) {
  const out = path.join(here, 'rec', f.replace(/\.gz$/, ''));
  if (f.endsWith('.rec.gz') && !existsSync(out)) writeFileSync(out, gunzipSync(readFileSync(path.join(here, 'rec', f))));
}

const runDir = path.join(here, 'run');
mkdirSync(runDir, { recursive: true });
const rex = await startRex(runDir);
const server = spawn(['bun', path.join(here, 'server.ts')], {
  env: { ...process.env, REX_SOCKET: rex.socket, REX_PID: String(rex.pid), BENCH_PORT: String(port), HRDLE_DATA_DIR: path.join(runDir, 'hrdle-data') },
  stdout: 'inherit',
  stderr: 'inherit',
});
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100; i++) {
  if (await fetch(`${base}/stats`).then((r) => r.ok, () => false)) break;
  await Bun.sleep(200);
}
const post = async (p: string, body?: unknown) => {
  const r = await fetch(`${base}${p}`, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${p}: ${await r.text()}`);
  return r.json();
};

const browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'],
});
/** The browser's processes: everything under this runner whose command line is Chromium's. */
function browserPids(): number[] {
  return tree(process.pid).filter((p) => {
    try {
      return readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('chrom');
    } catch {
      return false;
    }
  });
}

const results: Array<Record<string, unknown>> = [];
try {
  for (const c of CASES) {
    for (const mode of modes) {
      for (let r = 0; r < repeat; r++) {
        const label = `${c.scenario} x${c.boxes} ${mode} #${r + 1}`;
        process.stdout.write(`${label} ... `);
        await post('/setup', { scenario: c.scenario, boxes: c.boxes, mode });
        const cols = c.boxes <= 1 ? 1 : 4;
        const page = await browser.newPage({ viewport: { width: c.boxes <= 1 ? 1200 : 2100, height: c.boxes <= 1 ? 800 : 330 * Math.ceil(c.boxes / cols) + 40 } });
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Performance.enable');
        await page.goto(`${base}/?mode=${mode}&boxes=${c.boxes}&font=${c.font}`);
        await page.waitForFunction(() => (window as any).__bench?.ready(), null, { timeout: 30000 });
        await Bun.sleep(500);
        await page.evaluate(() => (window as any).__bench.reset());
        await post('/reset-stats');
        const pids = browserPids();
        const cpu0 = browserCpu(pids);
        const perf0 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
        const t0 = performance.now();
        await post('/start');
        await Bun.sleep(recDuration(c.scenario) + 2500);
        const wall = (performance.now() - t0) / 1000;
        const pageM = await page.evaluate(() => (window as any).__bench.metrics());
        const perf1 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
        const browserCpuMs = browserCpu(browserPids()) - cpu0;
        const rss = browserRss(browserPids());
        const srv = await (await fetch(`${base}/stats`)).json();
        // Does the page show what Rex shows?
        const truth = (await (await fetch(`${base}/truth`, { method: 'POST' })).json()) as string[];
        const texts = (await page.evaluate(() => (window as any).__bench.texts())) as string[];
        const norm = (s: string) => s.split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').replace(/\n+$/, '');
        const matching = texts.filter((t, i) => norm(t) === norm(truth[i] ?? '')).length;
        // Reconnect: a fresh connection per box, counted until each is drawn.
        await page.evaluate(() => (window as any).__bench.reconnect());
        await page.waitForFunction(() => (window as any).__bench.reconnectResult().done, null, { timeout: 10000 }).catch(() => {});
        const rec = await page.evaluate(() => (window as any).__bench.reconnectResult());
        const row = {
          scenario: c.scenario,
          boxes: c.boxes,
          mode,
          renderer: pageM.renderer,
          run: r + 1,
          seconds: wall,
          bytes: pageM.bytes,
          bytesPerSec: pageM.bytes / wall,
          messages: pageM.messages,
          renderMsP50: pageM.renderMsP50,
          renderMsP95: pageM.renderMsP95,
          renderMsMax: pageM.renderMsMax,
          renders: pageM.renders,
          frames: pageM.frames,
          dropped: pageM.dropped,
          frameMax: pageM.frameMax,
          mainThreadMs: ((perf1.TaskDuration ?? 0) - (perf0.TaskDuration ?? 0)) * 1000,
          scriptMs: ((perf1.ScriptDuration ?? 0) - (perf0.ScriptDuration ?? 0)) * 1000,
          browserCpuPct: (browserCpuMs / 1000 / wall) * 100,
          browserRssMB: rss / 1e6,
          jsHeapMB: (perf1.JSHeapUsedSize ?? 0) / 1e6,
          serverCpuPct: (srv.serverCpuMs / 1000 / srv.seconds) * 100,
          rexCpuPct: srv.rexCpuMs === null ? null : (srv.rexCpuMs / 1000 / srv.seconds) * 100,
          rexReads: srv.rexReads,
          serverRssMB: srv.serverRss / 1e6,
          vtWasmMB: srv.vtWasmBytes / 1e6,
          contextLost: pageM.contextLost,
          gpuStats: pageM.gpuStats,
          screensMatching: `${matching}/${c.boxes}`,
          failedReads: srv.failedReads,
          reconnectBytes: rec.bytes,
          reconnectMs: rec.done ? rec.msMax : null,
        };
        results.push(row);
        console.log(
          `${Math.round(row.bytesPerSec / 1024)} KiB/s, render p95 ${row.renderMsP95.toFixed(2)}ms, dropped ${row.dropped}, browser CPU ${row.browserCpuPct.toFixed(0)}%, match ${row.screensMatching}`,
        );
        await page.close();
        await post('/teardown');
      }
    }
  }
} finally {
  await browser.close();
  server.kill();
  await rex.stop();
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync(path.join(here, 'results'), { recursive: true });
writeFileSync(path.join(here, 'results', `${stamp}.json`), JSON.stringify(results, null, 2));

// Medians across repeats.
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const groups = new Map<string, Array<Record<string, unknown>>>();
for (const r of results) {
  const k = `${r.scenario}|${r.boxes}|${r.mode}`;
  groups.set(k, [...(groups.get(k) ?? []), r]);
}
const f = (v: number, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '-');
const lines = [
  `# Bench results (${stamp})`,
  '',
  `Repeats per case: ${repeat} (medians). Headless Chromium on the host GPU (AMD RDNA2, Vulkan); WebGL and WebGPU both hardware.`,
  '',
  '| scenario | boxes | mode | KiB/s | msgs | render p50/p95/max ms | dropped frames | browser CPU % | main thread ms | browser RSS MB | JS heap MB | server CPU % | Rex CPU % | Rex reads (failed) | screens match | reconnect KiB | reconnect ms | ctx lost |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
];
for (const [, rs] of groups) {
  const g = (k: string) => median(rs.map((r) => Number(r[k])));
  const r0 = rs[0];
  lines.push(
    `| ${r0.scenario} | ${r0.boxes} | ${r0.mode}${r0.renderer !== r0.mode ? ` (${r0.renderer})` : ''} | ${f(g('bytesPerSec') / 1024, 1)} | ${f(g('messages'))} | ${f(g('renderMsP50'), 2)} / ${f(g('renderMsP95'), 2)} / ${f(g('renderMsMax'), 1)} | ${f(g('dropped'))} | ${f(g('browserCpuPct'))} | ${f(g('mainThreadMs'))} | ${f(g('browserRssMB'))} | ${f(g('jsHeapMB'), 1)} | ${f(g('serverCpuPct'), 1)} | ${f(g('rexCpuPct'), 1)} | ${f(g('rexReads'))}${g('failedReads') ? ` (${f(g('failedReads'))})` : ''} | ${rs.map((r) => r.screensMatching).join(' ')} | ${f(g('reconnectBytes') / 1024, 1)} | ${rs.some((r) => r.reconnectMs === null) ? 'never' : f(g('reconnectMs'))} | ${f(g('contextLost'))} |`,
  );
}
writeFileSync(path.join(here, 'RESULTS.md'), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
process.exit(0);
