// The bench page: N boxes of one kind, each fed by its own WebSocket, with
// the measurements the runner reads back through window.__bench.
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Canvas2DView } from '../../cellwire/src/canvas2d';
import { CellGrid } from '../../cellwire/src/grid';
import { CellwireGpu } from '../../cellwire/src/webgpu';
import { viewportToVTSequence } from '../../../frontend/src/utils/viewport-render';

const q = new URLSearchParams(location.search);
const mode = (q.get('mode') ?? 'cellwire') as 'viewport' | 'raw' | 'cellwire' | 'cellwire2d';
const n = Number(q.get('boxes') ?? 1);
const fontSize = Number(q.get('font') ?? 14);
// Fonts installed on the bench machine; the first one sets the cell width.
const FONT = '"Liberation Mono", "Noto Sans CJK JP", "Noto Color Emoji", monospace';

interface BoxState {
  ws: WebSocket | null;
  bytes: number;
  messages: number;
  /** Bytes and time to the first drawn frame after (re)connecting. */
  connectAt: number;
  firstBytes: number;
  firstDrawnMs: number | null;
  awaitingFirst: boolean;
  text(): string;
  onMessage(data: ArrayBuffer | string): void;
  pendingAck?: number;
}

const m = {
  handleMs: 0,
  renderMs: [] as number[],
  frameIntervals: [] as number[],
  contextLost: 0,
  renders: 0,
};

const container = document.getElementById('boxes') as HTMLElement;
const boxes: BoxState[] = [];
let gpu: CellwireGpu | null = null;
let renderer = mode;

function connect(i: number) {
  const b = boxes[i];
  b.ws?.close();
  const ws = new WebSocket(`ws://${location.host}/ws?box=${i}`);
  ws.binaryType = 'arraybuffer';
  b.ws = ws;
  b.connectAt = performance.now();
  b.firstBytes = 0;
  b.firstDrawnMs = null;
  b.awaitingFirst = true;
  ws.onmessage = (ev) => {
    const size = typeof ev.data === 'string' ? new TextEncoder().encode(ev.data).length : (ev.data as ArrayBuffer).byteLength;
    b.bytes += size;
    b.messages++;
    if (b.awaitingFirst) b.firstBytes += size;
    const t0 = performance.now();
    b.onMessage(ev.data);
    m.handleMs += performance.now() - t0;
  };
}

function firstDrawn(b: BoxState) {
  if (!b.awaitingFirst) return;
  b.awaitingFirst = false;
  b.firstDrawnMs = performance.now() - b.connectAt;
}

function makeXterm(i: number, raw: boolean): BoxState {
  const el = document.createElement('div');
  el.className = 'box';
  container.appendChild(el);
  const term = new Terminal({
    cols: 120,
    rows: 36,
    fontSize,
    fontFamily: FONT,
    lineHeight: 1,
    scrollback: raw ? 1000 : 0,
    allowProposedApi: true,
    cursorBlink: false,
    rescaleOverlappingGlyphs: true,
    drawBoldTextInBrightColors: false,
  });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.open(el);
  // Hrdle's handling: drop the WebGL addon on context loss, try once more.
  const webgl = new WebglAddon();
  webgl.onContextLoss(() => {
    m.contextLost++;
    webgl.dispose();
  });
  term.loadAddon(webgl);
  // biome-ignore lint/suspicious/noExplicitAny: xterm's private render service, measured only
  const rs = (term as any)._core?._renderService;
  if (rs?._renderRows) {
    const orig = rs._renderRows.bind(rs);
    rs._renderRows = (a: number, z: number) => {
      const t0 = performance.now();
      orig(a, z);
      m.renderMs.push(performance.now() - t0);
      m.renders++;
    };
  }
  const st: BoxState = {
    ws: null,
    bytes: 0,
    messages: 0,
    connectAt: 0,
    firstBytes: 0,
    firstDrawnMs: null,
    awaitingFirst: true,
    text() {
      const buf = term.buffer.active;
      const out: string[] = [];
      for (let y = 0; y < term.rows; y++) out.push(buf.getLine(buf.viewportY + y)?.translateToString(true) ?? '');
      return out.join('\n');
    },
    onMessage(data) {
      if (raw) {
        term.write(new Uint8Array(data as ArrayBuffer), () => firstDrawn(st));
      } else {
        const msg = JSON.parse(data as string);
        if (msg.type !== 'viewport') return;
        term.write(viewportToVTSequence(msg.viewport), () => firstDrawn(st));
      }
    },
  };
  return st;
}

function makeCellwire(i: number): BoxState {
  const canvas = document.createElement('canvas');
  const el = document.createElement('div');
  el.className = 'box';
  el.appendChild(canvas);
  container.appendChild(el);
  const grid = new CellGrid();
  const font = { family: FONT, size: fontSize, lineHeight: 1.2, devicePixelRatio: 1 };
  const view = gpu ? gpu.createView(canvas, grid, { font }) : new Canvas2DView(canvas, grid, { font });
  const st: BoxState = {
    ws: null,
    bytes: 0,
    messages: 0,
    connectAt: 0,
    firstBytes: 0,
    firstDrawnMs: null,
    awaitingFirst: true,
    text: () => grid.text(),
    onMessage(data) {
      const r = grid.apply(new Uint8Array(data as ArrayBuffer));
      if (r.type === 'frame' && r.seq !== undefined) st.pendingAck = r.seq;
      scheduleRender();
    },
  };
  (st as BoxState & { view: unknown }).view = view;
  return st;
}

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    const t0 = performance.now();
    if (gpu) gpu.renderAll();
    else for (const b of boxes) ((b as BoxState & { view: Canvas2DView }).view).render();
    m.renderMs.push(performance.now() - t0);
    m.renders++;
    for (const b of boxes) {
      if (b.pendingAck !== undefined) {
        b.ws?.send(JSON.stringify({ t: 'ack', seq: b.pendingAck }));
        b.pendingAck = undefined;
        firstDrawn(b);
      }
    }
  });
}

let lastFrame = 0;
function tick(t: number) {
  if (lastFrame) m.frameIntervals.push(t - lastFrame);
  lastFrame = t;
  requestAnimationFrame(tick);
}

async function main() {
  if (mode === 'cellwire') {
    gpu = await CellwireGpu.create();
    if (!gpu) renderer = 'cellwire2d';
  }
  for (let i = 0; i < n; i++) {
    boxes.push(mode === 'viewport' || mode === 'raw' ? makeXterm(i, mode === 'raw') : makeCellwire(i));
  }
  for (let i = 0; i < n; i++) connect(i);
  requestAnimationFrame(tick);
}

function pct(xs: number[], p: number) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

// biome-ignore lint/suspicious/noExplicitAny: read by the runner
(window as any).__bench = {
  renderer: () => renderer,
  ready: () => boxes.length === n && boxes.every((b) => !b.awaitingFirst),
  reset() {
    m.handleMs = 0;
    m.renderMs = [];
    m.frameIntervals = [];
    m.renders = 0;
    if (gpu) Object.assign(gpu.stats, { buildMs: 0, uploadMs: 0, encodeMs: 0, submitMs: 0, glyphs: 0, calls: 0 });
    for (const b of boxes) {
      b.bytes = 0;
      b.messages = 0;
    }
  },
  metrics() {
    const fi = m.frameIntervals;
    return {
      renderer,
      bytes: boxes.reduce((s, b) => s + b.bytes, 0),
      messages: boxes.reduce((s, b) => s + b.messages, 0),
      handleMs: m.handleMs,
      renders: m.renders,
      renderMsTotal: m.renderMs.reduce((a, b) => a + b, 0),
      renderMsP50: pct(m.renderMs, 50),
      renderMsP95: pct(m.renderMs, 95),
      renderMsMax: Math.max(0, ...m.renderMs),
      frames: fi.length,
      frameP95: pct(fi, 95),
      frameMax: Math.max(0, ...fi),
      // A frame at 60Hz is 16.7ms; one that took more than 1.5 of them missed a vsync.
      dropped: fi.filter((x) => x > 25).length,
      contextLost: m.contextLost,
      // biome-ignore lint/suspicious/noExplicitAny: Chrome only
      gpuStats: gpu ? { ...gpu.stats } : null,
      jsHeap: (performance as any).memory?.usedJSHeapSize ?? null,
    };
  },
  texts: () => boxes.map((b) => b.text()),
  /** Cells whose glyph the GPU view does not hold although the grid has text there. */
  missingGlyphs() {
    const out: string[] = [];
    for (const b of boxes) {
      const v = (b as BoxState & { view: { instances?: Uint32Array; grid: CellGrid } }).view;
      if (!v.instances) continue;
      const g = v.grid;
      for (let i = 0; i < g.cols * g.rows; i++) {
        const t = g.cellText(i);
        if (g.wd[i] !== 0 && t !== ' ' && t !== '' && !((v.instances[i * 4] >>> 20) & 1)) out.push(`${Math.floor(i / g.cols)},${i % g.cols}:${t}`);
      }
    }
    return out;
  },
  reconnect() {
    for (let i = 0; i < boxes.length; i++) connect(i);
  },
  reconnectResult: () => ({
    done: boxes.every((b) => !b.awaitingFirst),
    bytes: boxes.reduce((s, b) => s + b.firstBytes, 0),
    msMax: Math.max(0, ...boxes.map((b) => b.firstDrawnMs ?? 0)),
  }),
};

void main();
