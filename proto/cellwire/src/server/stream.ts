import type { ClientMessage } from '../protocol';
import { ScreenEncoder } from './encoder';
import type { ScreenSource } from './source';

export interface StreamOptions {
  /** Shortest time between two frames. */
  minIntervalMs?: number;
  /**
   * Frames sent but not yet acknowledged before the stream waits. A slow
   * client then gets fewer, newer frames instead of a queue of stale ones.
   */
  window?: number;
}

/**
 * One client's view of one screen: frames paced by the client's own
 * acknowledgements, the way mosh paces its screen states. Output that arrives
 * while a frame is outstanding is folded into the next one rather than queued.
 */
export class CellwireStream {
  private encoder: ScreenEncoder;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSend = 0;
  private acked = 0;
  private sent = 0;
  private wantKey = true;
  private closed = false;
  private readonly minInterval: number;
  private readonly window: number;

  constructor(
    source: ScreenSource,
    private readonly send: (bytes: Uint8Array) => void,
    opts: StreamOptions = {},
  ) {
    this.encoder = new ScreenEncoder(source);
    this.minInterval = opts.minIntervalMs ?? 16;
    this.window = opts.window ?? 2;
    this.schedule();
  }

  /** Call after the source has changed (output written to it, a resize). */
  changed(): void {
    this.schedule();
  }

  handle(msg: ClientMessage): void {
    if (msg.t === 'ack') {
      this.acked = Math.max(this.acked, msg.seq);
      this.schedule();
    } else if (msg.t === 'keyframe') {
      this.wantKey = true;
      this.acked = this.sent;
      this.schedule();
    } else if (msg.t === 'history') {
      this.send(this.encoder.encodeHistory(msg.id, msg.start, msg.count));
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(): void {
    if (this.closed || this.timer) return;
    if (this.sent - this.acked >= this.window) return;
    const wait = Math.max(0, this.minInterval - (performance.now() - this.lastSend));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, wait);
  }

  private flush(): void {
    if (this.closed || this.sent - this.acked >= this.window) return;
    const frame = this.encoder.encode(this.wantKey);
    if (!frame) return;
    this.wantKey = false;
    this.sent++;
    this.lastSend = performance.now();
    this.send(frame);
  }
}
