// Runs in the page, before the app: what the browser benchmarks read back.
// Passed to the browser as source, so it must not close over anything.

/**
 * Installed before the app: counts what arrives on /ws/mux, times every task
 * the app runs (timers, animation frames, socket messages) against the frame
 * it ran in, and notes when each block's first frame lands on a socket.
 */
export function instrument() {
  const w = window as unknown as Record<string, unknown>;
  const now = () => performance.now();
  const S = {
    bytes: 0,
    msgs: 0,
    work: 0,
    intervals: [] as number[],
    perFrame: [] as number[],
    last: 0,
    sockets: [] as WebSocket[],
    openAt: 0,
    first: new Map<string, number>(),
    slots: new Map<number, string>(),
    fontLoads: 0,
    hidden: false,
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') S.hidden = true;
  });
  document.fonts?.addEventListener('loadingdone', () => S.fontLoads++);
  const timed = <T extends (...a: never[]) => unknown>(fn: T): T =>
    (typeof fn !== 'function'
      ? fn
      : function (this: unknown, ...a: never[]) {
          const t = now();
          try {
            return fn.apply(this, a);
          } finally {
            S.work += now() - t;
          }
        }) as T;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf(timed(cb));
  const st = window.setTimeout.bind(window);
  window.setTimeout = ((cb: TimerHandler, ms?: number, ...a: unknown[]) => st(timed(cb as () => void), ms, ...a)) as typeof setTimeout;
  const loop = (t: number) => {
    if (S.last) {
      S.intervals.push(t - S.last);
      S.perFrame.push(S.work);
    }
    S.work = 0;
    S.last = t;
    raf(loop);
  };
  raf(loop);
  const note = (e: MessageEvent) => {
    const d = e.data;
    if (d instanceof ArrayBuffer) {
      S.bytes += d.byteLength;
      const blockId = S.slots.get(new DataView(d).getUint16(0, true));
      if (blockId && !S.first.has(blockId)) S.first.set(blockId, now());
    } else if (typeof d === 'string') {
      S.bytes += d.length;
      if (d.startsWith('{"type":"viewport"') || d.startsWith('{"type":"cells-slot"')) {
        const m = JSON.parse(d);
        if (m.type === 'cells-slot') S.slots.set(m.slot, m.blockId);
        else if (!S.first.has(m.viewport.blockId)) S.first.set(m.viewport.blockId, now());
      }
    }
    S.msgs++;
  };
  const Native = window.WebSocket;
  class Counted extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      if (!String(url).includes('/ws/mux')) return;
      S.sockets.push(this);
      this.addEventListener('open', () => {
        S.openAt = now();
        S.first = new Map();
        S.slots = new Map();
      });
      this.addEventListener('message', note);
    }
    set onmessage(fn: ((e: MessageEvent) => void) | null) {
      super.onmessage = fn ? timed(fn) : null;
    }
    get onmessage() {
      return super.onmessage;
    }
  }
  window.WebSocket = Counted as typeof WebSocket;
  w.__bb = {
    reset() {
      S.bytes = 0;
      S.msgs = 0;
      S.intervals = [];
      S.perFrame = [];
      S.hidden = document.visibilityState !== 'visible';
    },
    metrics() {
      return { bytes: S.bytes, msgs: S.msgs, intervals: S.intervals, perFrame: S.perFrame, fontLoads: S.fontLoads, hidden: S.hidden || document.visibilityState !== 'visible' };
    },
    /** Drops the socket as a network would; the app reconnects on its own after 2s. */
    drop() {
      S.openAt = -1;
      S.sockets.at(-1)?.close(4000, 'bench');
    },
    firstFrames(n: number) {
      if (S.openAt < 0 || S.first.size < n) return null;
      return { ms: Math.max(...S.first.values()) - S.openAt, bytes: S.bytes };
    },
  };
}
