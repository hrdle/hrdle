// The browser benchmark on an Android device's Chrome, over adb and CDP:
// the page is the one a running dev server serves (built, not vite), and the
// scenarios play in a session made on that server for each case.
//
//   bun scripts/bench-terminal/tablet.ts --device <adb serial or host:port> \
//     --origin https://<host>.ts.net:3457 --label pad
//
// Opening the page brings Chrome to the front on the device. Point --origin
// at a server running on a Rex of its own, never the user's.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IDENTITY } from '../../shared/identity';
import { instrument } from './page-probe';

const here = import.meta.dir;
const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const device = opt('device', '');
const origin = opt('origin', '');
const label = opt('label', 'device');
const only = opt('only', '');
const panesFilter = opt('panes', '');
const modes = opt('modes', 'xterm,cells').split(',');
const cdpPort = Number(opt('cdp-port', '9441'));
if (!origin || !device) throw new Error('--device and --origin are required');

const DURATION: Record<string, number> = { bulk: 8000, fullscreen: 10500, htop: 14500, claude: 21000, cjk: 12500 };
/** Font size per pane count on a tablet held in landscape. */
const FONT: Record<number, number> = { 1: 14, 4: 11, 16: 8 };
const GRID: Record<number, [number, number]> = { 1: [1, 1], 4: [2, 2], 16: [4, 4] };
const CASES = [
  ['claude', 1], ['fullscreen', 1], ['cjk', 1], ['bulk', 1],
  ['claude', 4], ['fullscreen', 4],
  ['claude', 16], ['fullscreen', 16],
]
  .map(([scenario, panes]) => ({ scenario: scenario as string, panes: panes as number }))
  .filter((c) => !only || only.split(',').includes(c.scenario))
  .filter((c) => !panesFilter || panesFilter.split(',').map(Number).includes(c.panes));

const adb = (...a: string[]) => execFileSync('adb', ['-s', device, ...a]).toString();

/** CPU ms of each kind of Chrome process on the device: the browser, renderers (sandboxed) and the GPU process (privileged). */
function chromeCpuMs(): Record<string, number> {
  const out = adb('shell', 'for p in $(ps -A | grep com.android.chrome | awk \'{print $2}\'); do echo $(cut -d" " -f14,15 /proc/$p/stat) $(cat /proc/$p/cmdline | tr "\\0" " "); done');
  const by: Record<string, number> = { browser: 0, renderer: 0, gpu: 0, other: 0 };
  for (const line of out.trim().split('\n')) {
    const [u, k, name = ''] = line.trim().split(' ');
    const kind = name.includes('sandboxed') ? 'renderer' : name.includes('privileged') ? 'gpu' : name === 'com.android.chrome' ? 'browser' : 'other';
    by[kind] += ((Number(u) || 0) + (Number(k) || 0)) * 10;
  }
  return by;
}

const api = async <T>(p: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(origin + p, { ...init, headers: { 'content-type': 'application/json' }, tls: { rejectUnauthorized: false } } as RequestInit);
  if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
};

const quantile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

// --- CDP ---------------------------------------------------------------------

class Cdp {
  private id = 0;
  private waiting = new Map<number, (r: { result?: unknown; error?: { message: string } }) => void>();
  readonly console: string[] = [];
  constructor(private ws: WebSocket) {
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.method === 'Runtime.consoleAPICalled') {
        this.console.push((m.params.args as Array<{ value?: unknown }>).map((a) => String(a.value ?? '')).join(' '));
      }
      if (m.id && this.waiting.has(m.id)) {
        this.waiting.get(m.id)?.(m);
        this.waiting.delete(m.id);
      }
    };
  }
  static async open(url: string) {
    const ws = new WebSocket(url);
    await new Promise((r, j) => {
      ws.onopen = r;
      ws.onerror = j;
    });
    return new Cdp(ws);
  }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) =>
      this.waiting.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result as T))),
    );
  }
  async eval<T>(expr: string): Promise<T> {
    const r = await this.send<{ result: { value: T }; exceptionDetails?: unknown }>('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error(`eval failed: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
    return r.result.value;
  }
  close() {
    this.ws.close();
  }
}

/** Chrome on Android makes no tab through /json/new, so the page is opened as a link would open it. */
async function openTab(): Promise<{ cdp: Cdp; id: string }> {
  adb('forward', `tcp:${cdpPort}`, 'localabstract:chrome_devtools_remote');
  const url = `${origin}/?bench=${Date.now()}`;
  adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${url}'`, 'com.android.chrome');
  for (let i = 0; i < 50; i++) {
    const tabs = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as Array<{ id: string; url: string; webSocketDebuggerUrl: string }>;
    const tab = tabs.find((t) => t.url === url);
    if (tab) return { cdp: await Cdp.open(tab.webSocketDebuggerUrl), id: tab.id };
    await Bun.sleep(200);
  }
  throw new Error('the page did not open on the device');
}

// --- One case ----------------------------------------------------------------

async function makeSession(panes: number): Promise<{ sessionId: string; blocks: string[] }> {
  const created = await api<{ id: string }>('/api/sessions', {
    method: 'POST',
    body: JSON.stringify({ name: `t-bench-${panes}`, agent: 'shell', workingDir: '/tmp' }),
  });
  const sessionId = created.id;
  type Listed = { id: string; blocks?: Array<{ blockId: string }> };
  const blocks = async () => {
    const l = await api<Listed[] | { sessions: Listed[] }>('/api/sessions');
    const s = (Array.isArray(l) ? l : l.sessions).find((x) => x.id === sessionId);
    return (s?.blocks ?? []).map((b) => b.blockId);
  };
  const [cols, rows] = GRID[panes];
  for (let c = 1; c < cols; c *= 2) {
    for (const id of await blocks()) await api(`/api/sessions/${sessionId}/blocks/${id}/split`, { method: 'POST', body: '{"direction":"h"}' });
  }
  for (let r = 1; r < rows; r *= 2) {
    for (const id of await blocks()) await api(`/api/sessions/${sessionId}/blocks/${id}/split`, { method: 'POST', body: '{"direction":"v"}' });
  }
  return { sessionId, blocks: await blocks() };
}

async function runCase(cdp: Cdp, mode: string, scenario: string, panes: number) {
  const { sessionId, blocks } = await makeSession(panes);
  try {
    const prefix = IDENTITY.storagePrefix;
    const setup = `(() => {
      localStorage.setItem('${prefix}onboarding-completed', 'true');
      localStorage.setItem('${prefix}onboarding-sessionlist-completed', 'true');
      localStorage.setItem('${prefix}terminal-renderer', '${mode.startsWith('cells') ? 'cells' : 'xterm'}');
      localStorage.setItem('${prefix}terminal-font-size-${sessionId}', '${FONT[panes]}');
    })();`;
    const scripts: string[] = [];
    for (const source of [setup, `(${instrument.toString()})();`]) {
      const r = await cdp.send<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source });
      scripts.push(r.identifier);
    }
    cdp.console.length = 0;
    // cells-webgl, cells-webgpu: that engine only. cells: the page's own choice.
    const engine = mode.startsWith('cells-') ? `&cellgl=${mode.slice('cells-'.length)}` : '';
    await cdp.send('Page.navigate', { url: `${origin}/?workspace=${encodeURIComponent(sessionId)}${engine}` });
    await Bun.sleep(6000);
    const said = cdp.console.find((l) => l.startsWith('[cellwire] renderer: '));
    const renderer = mode.startsWith('cells') ? (said?.slice('[cellwire] renderer: '.length) ?? 'unknown') : 'xterm';
    if (engine && renderer !== mode.slice('cells-'.length)) throw new Error(`asked for ${mode}, the page drew with ${renderer}`);

    const input = (b: string, data: string) =>
      api(`/api/sessions/${sessionId}/blocks/${b}/input`, { method: 'POST', body: JSON.stringify({ data }) });
    for (const b of blocks) await input(b, `bun ${path.join(here, 'play.ts')} ${scenario}\r`);
    const readyBy = Date.now() + 60_000;
    for (const b of blocks) {
      for (;;) {
        const v = await api<{ lines?: string[] }>(`/api/sessions/${sessionId}/blocks/${b}/viewport?lines=500`);
        if ((v.lines ?? []).some((l) => l.includes('REPLAY-READY'))) break;
        if (Date.now() > readyBy) throw new Error('panes never became ready');
        await Bun.sleep(300);
      }
    }
    await Bun.sleep(3000);

    await cdp.eval('window.__bb.reset()');
    const perf = async () =>
      Object.fromEntries((await cdp.send<{ metrics: Array<{ name: string; value: number }> }>('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    const perf0 = await perf();
    const cpu0 = chromeCpuMs();
    const t0 = performance.now();
    await Promise.all(blocks.map((b) => input(b, 'x')));
    await Bun.sleep(DURATION[scenario] + 2000);
    const secs = (performance.now() - t0) / 1000;
    const cpu1 = chromeCpuMs();
    const pct = (k: string) => ((cpu1[k] - cpu0[k]) / 1000 / secs) * 100;
    const cpu = Object.keys(cpu1).reduce((s, k) => s + cpu1[k] - cpu0[k], 0);
    const m = await cdp.eval<{ bytes: number; msgs: number; intervals: number[]; perFrame: number[]; hidden: boolean }>('window.__bb.metrics()');
    // Another tab in front means the page stopped drawing and that tab's work was counted.
    if (m.hidden) throw new Error('the page went to the background during the case');
    const perf1 = await perf();
    const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
    mkdirSync(path.join(here, 'results', 'shots'), { recursive: true });
    writeFileSync(path.join(here, 'results', 'shots', `${label}-${mode}-${scenario}-${panes}.jpg`), Buffer.from(shot.data, 'base64'));

    const vsync = quantile(m.intervals, 0.5) || 16.7;
    const dropped = m.intervals.reduce((s, i) => s + Math.max(0, Math.round(i / vsync) - 1), 0);
    const busy = m.perFrame.filter((x) => x > 0.05);

    await cdp.eval('window.__bb.drop()');
    let reconnect: { ms: number; bytes: number } | null = null;
    for (let i = 0; i < 300 && !reconnect; i++) {
      await Bun.sleep(100);
      reconnect = await cdp.eval(`window.__bb.firstFrames(${blocks.length})`);
    }

    for (const identifier of scripts) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    return {
      renderer,
      vsyncMs: vsync,
      wsKiBs: m.bytes / secs / 1024,
      frameWorkP50: quantile(busy, 0.5),
      frameWorkP95: quantile(busy, 0.95),
      frameWorkMax: Math.max(0, ...busy),
      droppedPct: (dropped / Math.max(1, m.intervals.length + dropped)) * 100,
      mainThreadPct: (((perf1.TaskDuration ?? 0) - (perf0.TaskDuration ?? 0)) / secs) * 100,
      chromeCpuPct: (cpu / 1000 / secs) * 100,
      browserCpuPct: pct('browser'),
      rendererCpuPct: pct('renderer'),
      gpuCpuPct: pct('gpu'),
      jsHeapMB: (perf1.JSHeapUsedSize ?? 0) / 1048576,
      reconnectMs: reconnect?.ms ?? null,
      reconnectKiB: reconnect ? reconnect.bytes / 1024 : null,
    };
  } finally {
    // Closed twice: the first leaves it listed as lost, the second removes it.
    await api(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }).catch(() => {});
    await api(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }).catch(() => {});
  }
}

const { cdp, id } = await openTab();
await cdp.send('Page.enable');
await cdp.send('Runtime.enable');
// The app's service worker answers with the bundle it cached on an earlier
// visit, which would measure that build instead of the one being served.
// Removed rather than bypassed: bypassing needs the Network domain, which
// would send every WebSocket frame to this script while measuring.
await cdp.send('Page.navigate', { url: `${origin}/health` });
await Bun.sleep(2000);
await cdp.eval(
  '(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); for (const k of await caches.keys()) await caches.delete(k); return true; })()',
);
await cdp.send('Performance.enable');
const results: Array<Record<string, unknown>> = [];
const out = path.join(here, 'results', `tablet-${label}.json`);
mkdirSync(path.dirname(out), { recursive: true });
try {
  for (const c of CASES) {
    for (const mode of modes) {
      process.stdout.write(`${c.scenario} x${c.panes} ${mode} ... `);
      try {
        let r: Awaited<ReturnType<typeof runCase>> | null = null;
        for (let attempt = 0; attempt < 3 && !r; attempt++) {
          r = await runCase(cdp, mode, c.scenario, c.panes).catch((err: Error) => {
            if (!err.message.includes('background')) throw err;
            console.log(`(${err.message}, again) `);
            return null;
          });
        }
        if (!r) throw new Error('the page kept going to the background');
        results.push({ ...c, mode, ...r });
        console.log(
          `${r.renderer}: ws ${r.wsKiBs.toFixed(0)} KiB/s, frame work p95 ${r.frameWorkP95.toFixed(1)}ms, dropped ${r.droppedPct.toFixed(1)}%, chrome CPU ${r.chromeCpuPct.toFixed(0)}% (browser ${r.browserCpuPct.toFixed(0)} / renderer ${r.rendererCpuPct.toFixed(0)} / gpu ${r.gpuCpuPct.toFixed(0)}), main thread ${r.mainThreadPct.toFixed(0)}%, reconnect ${r.reconnectMs?.toFixed(0)}ms`,
        );
      } catch (err) {
        console.log(`failed: ${(err as Error).message}`);
        results.push({ ...c, mode, error: (err as Error).message });
      }
      writeFileSync(out, JSON.stringify({ label, at: new Date().toISOString(), results }, null, 2));
    }
  }
} finally {
  await cdp.send('Page.navigate', { url: 'about:blank' }).catch(() => {});
  cdp.close();
  await fetch(`http://127.0.0.1:${cdpPort}/json/close/${id}`).catch(() => {});
  adb('forward', '--remove', `tcp:${cdpPort}`);
}
console.log(`wrote ${out}`);
process.exit(0);
