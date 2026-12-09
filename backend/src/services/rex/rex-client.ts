import { homedir } from 'node:os';
import path from 'node:path';
import { connect } from 'node:net';
import WebSocket from 'ws';

/**
 * The control connection to a Rex server: `rex.control.v1` JSON over a
 * WebSocket on the server's Unix socket. Bun's own WebSocket cannot dial a
 * Unix socket, which is the only reason `ws` is a dependency.
 *
 * One connection is kept open for the whole process and reopened when it
 * drops. It is bootstrapped with `event_scope: 'all'` so that `block_event`s
 * (an agent's status, a block closing) reach `onEvent` listeners.
 */

const API_REVISION = 31;

export interface RexError {
  code?: string;
  message?: string;
  status?: number;
}

export class RexCallError extends Error {
  constructor(
    readonly method: string,
    readonly error: RexError,
  ) {
    super(`rex ${method}: ${error.message ?? error.code ?? 'failed'}`);
    this.name = 'RexCallError';
  }
}

/** One server event, unwrapped from its `session_event` / `block_event` envelopes. */
export interface RexEvent {
  type: string;
  sessionId?: string;
  blockId?: string;
  /** For a block event, its name without the creator, e.g. `program_status_changed`. */
  name?: string;
  payload: Record<string, unknown>;
}

export function rexSocketPath(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (env.REX_SOCKET) return env.REX_SOCKET;
  // The Mac app's server listens under Application Support; macOS has no
  // XDG_RUNTIME_DIR.
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'rex', 'server.sock');
  const runtime = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`;
  return path.join(runtime, 'rex', 'server.sock');
}

/**
 * A WebSocket to `endpoint` on the Rex server's Unix socket. ws takes the
 * socket path from the URL still percent-encoded, so a path with a space in it
 * (the Mac app's `Application Support`) names a file that is not there; the
 * connection is made to the real path instead.
 */
export function rexWebSocket(endpoint: string, protocols: string[], socketPath: string = rexSocketPath()): WebSocket {
  return new WebSocket(`ws+unix:///rex.sock:${endpoint}`, protocols, { createConnection: () => connect(socketPath) });
}

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;

type Pending = { method: string; resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> };

export function unwrapEvent(message: { payload?: { type?: string; payload?: Record<string, unknown> } }): RexEvent | null {
  const outer = message.payload;
  if (!outer?.type) return null;
  const body = outer.payload ?? {};
  if (outer.type !== 'session_event') return { type: outer.type, payload: body };
  const sessionId = body.session_id as string | undefined;
  const inner = body.event as { type?: string; payload?: Record<string, unknown> } | undefined;
  if (!inner?.type) return null;
  const p = inner.payload ?? {};
  if (inner.type !== 'block_event') return { type: inner.type, sessionId, payload: p };
  return {
    type: 'block_event',
    sessionId,
    blockId: p.block_id as string | undefined,
    name: p.name as string | undefined,
    payload: (p.payload as Record<string, unknown>) ?? {},
  };
}

export class RexClient {
  private ws: WebSocket | null = null;
  private ready: Promise<void> | null = null;
  private nextId = 0;
  private pending = new Map<string, Pending>();
  private listeners = new Set<(ev: RexEvent) => void>();
  private attached = new Set<string>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelay = RETRY_MIN_MS;
  private everConnected = false;

  constructor(
    private readonly socketPath: () => string = rexSocketPath,
    private readonly timeoutMs = 10_000,
  ) {}

  /** Call a server method. Opens (or reopens) the connection when needed. */
  async call<T = unknown>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
    await this.connect();
    const ws = this.ws;
    if (!ws) throw new RexCallError(method, { code: 'unavailable', message: 'not connected' });
    const id = String(++this.nextId);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RexCallError(method, { code: 'timeout', message: `no answer in ${this.timeoutMs}ms` }));
      }, this.timeoutMs);
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, timer });
      ws.send(JSON.stringify({ type: 'request', id, method, payload }));
    });
  }

  /** A block method, called by its short name (`write`, `format`, ...). */
  blockCall<T = unknown>(sessionId: string, blockId: string, method: string, args: Record<string, unknown> = {}): Promise<T> {
    return this.call<T>('block.method', { session_id: sessionId, block_id: blockId, method, args });
  }

  /**
   * Join a session as one of its clients. Only `data.connect` and block
   * ownership need this; everything else works from the bootstrap's scope.
   */
  async attach(sessionId: string): Promise<void> {
    if (this.attached.has(sessionId)) return;
    await this.call('session.attach', { session_id: sessionId });
    this.attached.add(sessionId);
  }

  onEvent(listener: (ev: RexEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.listeners.clear();
    this.ws?.close();
  }

  /**
   * Events only flow while the connection is open, and nothing else reopens
   * it until some request happens to be made: with no page open, a Rex restart
   * would silence every notification. So while anyone is listening, a lost
   * connection is retried on its own, backing off to RETRY_MAX_MS.
   */
  private scheduleReconnect(): void {
    if (this.retryTimer || this.listeners.size === 0) return;
    const delay = this.retryDelay;
    this.retryDelay = Math.min(delay * 2, RETRY_MAX_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect().catch(() => this.scheduleReconnect());
    }, delay);
  }

  private connect(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      const ws = rexWebSocket('/api/control', ['rex.control.v1'], this.socketPath());
      let welcomed = false;
      let bootstrapped = false;
      let failed = false;
      // A server that takes the socket and never says welcome would otherwise
      // hold `ready`, and every call behind it, forever.
      const handshake = setTimeout(
        () => fail(new RexCallError('hello', { code: 'timeout', message: `no welcome in ${this.timeoutMs}ms` })),
        this.timeoutMs,
      );
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'hello', api_revision: API_REVISION, client: { kind: 'other', name: 'hrdle', version: '1' } }));
      });
      ws.on('message', (data) => {
        let msg: { type?: string; id?: string; payload?: unknown; error?: RexError };
        try {
          msg = JSON.parse(String(data));
        } catch {
          return;
        }
        if (msg.type === 'welcome' && !welcomed) {
          welcomed = true;
          clearTimeout(handshake);
          // Bootstrapping on the raw socket: `call` would wait on `ready`.
          // A bootstrap that fails must take the connection down with it, or
          // the rejected `ready` would answer every later call until restart.
          const id = String(++this.nextId);
          const timer = setTimeout(() => {
            this.pending.delete(id);
            fail(new RexCallError('session.bootstrap', { code: 'timeout', message: `no answer in ${this.timeoutMs}ms` }));
          }, this.timeoutMs);
          this.pending.set(id, {
            method: 'session.bootstrap',
            resolve: () => {
              bootstrapped = true;
              this.ws = ws;
              this.retryDelay = RETRY_MIN_MS;
              resolve();
              // Whatever changed while it was down was not seen.
              if (this.everConnected) this.emit({ type: 'connection_restored', payload: {} });
              this.everConnected = true;
            },
            reject: (err) => fail(err),
            timer,
          });
          ws.send(JSON.stringify({ type: 'request', id, method: 'session.bootstrap', payload: { event_scope: 'all', attach_session_ids: [] } }));
          return;
        }
        if (msg.type === 'response' && msg.id) {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new RexCallError(p.method, msg.error));
          else p.resolve(msg.payload);
          return;
        }
        if (msg.type === 'event') {
          const ev = unwrapEvent(msg as Parameters<typeof unwrapEvent>[0]);
          if (ev) this.emit(ev);
        }
      });
      const fail = (err: unknown) => {
        if (failed) return;
        failed = true;
        clearTimeout(handshake);
        if (this.ws === ws) this.ws = null;
        this.ready = null;
        this.attached.clear();
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(err instanceof Error ? err : new Error(String(err)));
          this.pending.delete(id);
        }
        ws.close();
        this.scheduleReconnect();
        if (!bootstrapped) {
          reject(err);
          return;
        }
        // A dropped connection loses its event stream: tell listeners so a
        // cached list is rebuilt rather than trusted.
        this.emit({ type: 'connection_lost', payload: {} });
      };
      ws.on('error', fail);
      ws.on('close', () => fail(new Error('rex connection closed')));
    });
    return this.ready;
  }

  /** One listener's bug must not keep the event from the others, nor escape
   *  into the socket's handlers. */
  private emit(ev: RexEvent): void {
    for (const l of this.listeners) {
      try {
        l(ev);
      } catch (err) {
        console.warn('[rex] event listener failed:', err);
      }
    }
  }
}

export const rexClient = new RexClient();
