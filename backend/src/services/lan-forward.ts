/**
 * TCP through the phone: a listener on 127.0.0.1 here, a connection to one
 * approved address there, and the bytes between them over `/ws/lan`.
 *
 * Any program on this machine can use a listener while it is open; loopback
 * has no way to tell them apart. The approval on the phone, the one fixed
 * destination and the idle limit are what bound it.
 *
 * A port that is taken is refused, never swapped for another: a caller that
 * goes on to `adb connect` would reach whatever already listens there.
 */

import { randomBytes } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import {
  encodeLanFrame,
  LAN_FRAME,
  LAN_LIMITS,
  type LanForward,
  type LanForwardParams,
  LanForwardResultSchema,
  type LanFrame,
  windowPayload,
} from '../../../shared/lan';
import { LanError, type LanForwardHost, type LanRelay } from './lan-relay';

interface Stream {
  id: number;
  forward: Forward;
  socket: Socket;
  /** Bytes the app will still take. */
  credit: number;
  /** Bytes the app may still send. */
  allowance: number;
  queue: Buffer[];
  ended: boolean;
  finSent: boolean;
  finReceived: boolean;
}

interface Forward extends Omit<LanForward, 'connections'> {
  server: Server;
  streams: Set<Stream>;
  lastUsed: number;
}

export class LanForwards implements LanForwardHost {
  private readonly forwards = new Map<string, Forward>();
  private readonly streams = new Map<number, Stream>();
  private nextStream = 1;
  /** Being approved, so that five asked for at once are not all let through. */
  private opening = 0;
  private graceTimer: Timer | null = null;
  private idleTimer: Timer | null = null;

  constructor(
    private readonly relay: LanRelay,
    private readonly options = { reconnectMs: LAN_LIMITS.reconnectMs as number, minuteMs: 60_000 },
  ) {}

  list(): LanForward[] {
    return [...this.forwards.values()].map(({ server: _s, streams, lastUsed: _l, ...f }) => ({
      ...f,
      connections: streams.size,
    }));
  }

  async open(params: LanForwardParams, signal?: AbortSignal): Promise<LanForward> {
    if (this.forwards.size + this.opening >= LAN_LIMITS.forwards) {
      throw new LanError('busy', `${LAN_LIMITS.forwards} forwards are already open`);
    }
    this.opening++;
    // Bound before the person is asked, so an approval is never spent on a port
    // that turns out to be taken. Nobody is let in until it is approved.
    let server: Server | undefined;
    const id = randomBytes(4).toString('hex');
    try {
      server = await listen(params.localPort ?? 0);
      let forward: Forward | null = null;
      server.on('connection', (socket) => {
        if (forward && this.forwards.has(id)) this.accept(forward, socket);
        else socket.destroy();
      });
      const value = await this.relay.request(
        { op: 'forward', params: { forwardId: id, host: params.host, port: params.port, idleMinutes: params.idleMinutes } },
        signal,
      );
      const { ip } = LanForwardResultSchema.parse(value);
      // The connection can drop between the answer and here, and a forward made
      // then would never be suspended.
      if (!this.relay.status().connected) throw new LanError('disconnected', 'the connection to the phone was lost');
      forward = {
        id,
        localPort: (server.address() as { port: number }).port,
        host: params.host,
        ip,
        port: params.port,
        idleMinutes: params.idleMinutes,
        server,
        streams: new Set(),
        lastUsed: Date.now(),
      };
      this.forwards.set(id, forward);
      this.watchIdle();
      const { server: _s, streams: _st, lastUsed: _l, ...view } = forward;
      return { ...view, connections: 0 };
    } catch (err) {
      server?.close();
      this.relay.post({ type: 'forward-close', forwardId: id });
      throw err;
    } finally {
      this.opening--;
    }
  }

  close(id: string, reason: string, tellApp = true): boolean {
    const forward = this.forwards.get(id);
    if (!forward) return false;
    this.forwards.delete(id);
    forward.server.close();
    for (const stream of [...forward.streams]) this.drop(stream, false);
    if (tellApp) this.relay.post({ type: 'forward-close', forwardId: id });
    console.log(`[lan] forward ${id} closed: ${reason}`);
    if (this.forwards.size === 0 && this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    return true;
  }

  closeAll(reason: string): void {
    for (const id of [...this.forwards.keys()]) this.close(id, reason);
  }

  closedByApp(forwardId: string, reason: string): void {
    this.close(forwardId, reason, false);
  }

  suspend(): void {
    for (const stream of [...this.streams.values()]) this.drop(stream, false);
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = setTimeout(() => this.closeAll('the phone did not come back'), this.options.reconnectMs);
  }

  resume(held: string[]): void {
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
    const known = new Set(held);
    for (const id of [...this.forwards.keys()]) if (!known.has(id)) this.close(id, 'the app no longer holds it', false);
    for (const id of held) if (!this.forwards.has(id)) this.relay.post({ type: 'forward-close', forwardId: id });
  }

  frame({ kind, stream: id, payload }: LanFrame): void {
    const stream = this.streams.get(id);
    if (!stream) return;
    switch (kind) {
      case LAN_FRAME.data: {
        if (stream.finReceived || payload.length > stream.allowance) {
          this.drop(stream, true);
          return;
        }
        stream.allowance -= payload.length;
        stream.forward.lastUsed = Date.now();
        // A copy: the frame's memory belongs to the WebSocket's receive buffer.
        stream.socket.write(Buffer.from(payload), (err) => {
          if (err || this.streams.get(id) !== stream) return;
          stream.allowance += payload.length;
          this.relay.sendFrame(encodeLanFrame(LAN_FRAME.window, id, windowPayload(payload.length)));
        });
        return;
      }
      case LAN_FRAME.window:
        if (payload.length !== 4) {
          this.drop(stream, true);
          return;
        }
        stream.credit += Buffer.from(payload).readUInt32BE(0);
        this.pump(stream);
        return;
      case LAN_FRAME.fin:
        stream.finReceived = true;
        stream.socket.end();
        this.finishIfDone(stream);
        return;
      case LAN_FRAME.reset:
        this.drop(stream, false);
        return;
    }
  }

  private accept(forward: Forward, socket: Socket): void {
    if (!this.relay.status().connected || forward.streams.size >= LAN_LIMITS.streamsPerForward) {
      socket.destroy();
      return;
    }
    const stream: Stream = {
      id: this.nextStream++,
      forward,
      socket,
      credit: LAN_LIMITS.streamWindow,
      allowance: LAN_LIMITS.streamWindow,
      queue: [],
      ended: false,
      finSent: false,
      finReceived: false,
    };
    this.streams.set(stream.id, stream);
    forward.streams.add(stream);
    socket.setNoDelay(true);
    this.relay.sendFrame(encodeLanFrame(LAN_FRAME.open, stream.id, new TextEncoder().encode(forward.id)));
    socket.on('data', (chunk: Buffer) => {
      stream.queue.push(chunk);
      this.pump(stream);
    });
    socket.on('end', () => {
      stream.ended = true;
      this.pump(stream);
    });
    // 'close' follows, and does the cleaning up.
    socket.on('error', () => {});
    socket.on('close', () => this.drop(stream, !(stream.finSent && stream.finReceived)));
  }

  private pump(stream: Stream): void {
    while (stream.queue.length > 0 && stream.credit > 0) {
      const head = stream.queue[0];
      const take = Math.min(head.length, stream.credit, LAN_LIMITS.frameData);
      this.relay.sendFrame(encodeLanFrame(LAN_FRAME.data, stream.id, head.subarray(0, take)));
      stream.credit -= take;
      stream.forward.lastUsed = Date.now();
      if (take === head.length) stream.queue.shift();
      else stream.queue[0] = head.subarray(take);
    }
    if (stream.queue.length > 0) stream.socket.pause();
    else if (stream.socket.isPaused()) stream.socket.resume();
    if (stream.ended && !stream.finSent && stream.queue.length === 0) {
      stream.finSent = true;
      this.relay.sendFrame(encodeLanFrame(LAN_FRAME.fin, stream.id));
      this.finishIfDone(stream);
    }
  }

  /** Both directions are over; the socket flushes and closes by itself. */
  private finishIfDone(stream: Stream): void {
    if (stream.finSent && stream.finReceived) this.forget(stream);
  }

  private forget(stream: Stream): void {
    this.streams.delete(stream.id);
    stream.forward.streams.delete(stream);
  }

  private drop(stream: Stream, tellApp: boolean): void {
    if (!this.streams.has(stream.id)) return;
    this.forget(stream);
    if (tellApp) this.relay.sendFrame(encodeLanFrame(LAN_FRAME.reset, stream.id));
    stream.socket.destroy();
  }

  private watchIdle(): void {
    this.idleTimer ??= setInterval(() => {
      const now = Date.now();
      for (const f of [...this.forwards.values()]) {
        if (now - f.lastUsed >= f.idleMinutes * this.options.minuteMs) this.close(f.id, 'idle');
      }
    }, this.options.minuteMs / 6);
  }
}

function listen(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer({ allowHalfOpen: true });
    server.once('error', (err: NodeJS.ErrnoException) =>
      reject(
        err.code === 'EADDRINUSE'
          ? new LanError('port-in-use', `127.0.0.1:${port} is already in use`)
          : new LanError('failed', `cannot listen on 127.0.0.1:${port}: ${err.message}`),
      ),
    );
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
