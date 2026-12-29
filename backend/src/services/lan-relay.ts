/**
 * The companion app on the phone, and what is asked of it.
 *
 * The phone decides: it checks every destination again, asks the person, and
 * acts. This side matches answers to requests, bounds how long one may take,
 * and reports a request whose fate is unknown as exactly that. Nothing is ever
 * sent twice, since a repeated POST is a device switched twice.
 */

import { randomUUID } from 'node:crypto';
import {
  decodeLanFrame,
  LAN_LIMITS,
  LAN_PROTOCOL,
  type LanErrorCode,
  type LanFrame,
  LanAppMessageSchema,
  type LanRequest,
  type LanServerMessage,
} from '../../../shared/lan';

export class LanError extends Error {
  constructor(
    readonly code: LanErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export const NOT_CONNECTED =
  'the companion app is not connected (is LAN access switched on in it, and the phone online?)';

export interface LanConnection {
  send(data: string | Uint8Array): void;
  close(code: number, reason: string): void;
}

export interface LanForwardHost {
  /** The app is back, holding these. */
  resume(held: string[]): void;
  suspend(): void;
  frame(frame: LanFrame): void;
  closedByApp(forwardId: string, reason: string): void;
  closeAll(reason: string): void;
}

interface Pending {
  request: LanRequest;
  resolve(value: unknown): void;
  reject(err: LanError): void;
  timer: Timer;
  waitMs: number;
}

/** On top of the time the phone was given, for the round trip. */
const MARGIN_MS = 5_000;

function waitFor(request: LanRequest): number {
  if (request.op === 'activity') return Math.max(request.params.timeoutMs, request.params.accelMs) + MARGIN_MS;
  if (request.op === 'http') return request.params.timeoutMs + MARGIN_MS;
  if (request.op === 'scan') return request.params.durationMs + MARGIN_MS;
  if (request.op === 'speaker') return request.params.timeoutMs + MARGIN_MS;
  if (request.op === 'alert') return request.params.timeoutMs + MARGIN_MS;
  if (request.op === 'location') return request.params.timeoutMs + MARGIN_MS;
  return 15_000;
}

const changesSomething = (r: LanRequest) =>
  r.op === 'alert' ||
  (r.op === 'http' && r.params.method !== 'GET' && r.params.method !== 'HEAD') ||
  (r.op === 'speaker' && r.params.action !== 'status');

export class LanRelay {
  private connection: LanConnection | null = null;
  private appVersion: string | null = null;
  private readonly pending = new Map<string, Pending>();
  private forwards: LanForwardHost | null = null;

  constructor(
    private readonly serverName: string,
    private readonly approvalMs: number = LAN_LIMITS.approvalMs,
  ) {}

  setForwards(host: LanForwardHost): void {
    this.forwards = host;
  }

  status(): { connected: boolean; appVersion: string | null } {
    return { connected: this.connection !== null && this.appVersion !== null, appVersion: this.appVersion };
  }

  attach(connection: LanConnection): void {
    const previous = this.connection;
    if (previous) {
      this.detach(previous);
      previous.close(4000, 'replaced by a newer connection');
    }
    this.connection = connection;
    this.post({ type: 'welcome', protocol: LAN_PROTOCOL, server: this.serverName });
  }

  detach(connection: LanConnection): void {
    if (this.connection !== connection) return;
    this.connection = null;
    this.appVersion = null;
    for (const p of [...this.pending.values()]) p.reject(this.lost(p.request));
    this.forwards?.suspend();
  }

  /** Unpaired: nothing the phone was allowed stays open. */
  disconnect(reason: string): void {
    const connection = this.connection;
    this.forwards?.closeAll(reason);
    if (!connection) return;
    this.detach(connection);
    connection.close(4001, reason);
  }

  receive(connection: LanConnection, data: string | Uint8Array): void {
    if (this.connection !== connection) return;
    if (typeof data !== 'string') {
      const frame = decodeLanFrame(data);
      if (frame && this.appVersion !== null) this.forwards?.frame(frame);
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      return;
    }
    const parsed = LanAppMessageSchema.safeParse(raw);
    if (!parsed.success) return;
    const msg = parsed.data;
    switch (msg.type) {
      case 'hello':
        if (msg.protocol !== LAN_PROTOCOL) {
          this.detach(connection);
          connection.close(4002, `protocol ${LAN_PROTOCOL} expected`);
          return;
        }
        this.appVersion = msg.appVersion;
        this.forwards?.resume(msg.forwards);
        return;
      case 'awaiting-approval': {
        const p = this.pending.get(msg.id);
        if (p) this.arm(msg.id, p, this.approvalMs + p.waitMs);
        return;
      }
      case 'result': {
        const p = this.pending.get(msg.id);
        if (!p) return;
        if (msg.error) p.reject(new LanError(msg.error.code as LanErrorCode, msg.error.message));
        else p.resolve(msg.value);
        return;
      }
      case 'forward-close':
        this.forwards?.closedByApp(msg.forwardId, msg.reason);
        return;
    }
  }

  request(request: LanRequest, signal?: AbortSignal): Promise<unknown> {
    if (!this.status().connected) {
      return Promise.reject(new LanError('not-connected', NOT_CONNECTED));
    }
    if (this.pending.size >= LAN_LIMITS.concurrent) {
      return Promise.reject(new LanError('busy', `${LAN_LIMITS.concurrent} requests are already waiting on the phone`));
    }
    const id = randomUUID();
    const started = Date.now();
    return new Promise<unknown>((resolve, reject) => {
      const settle = (outcome: string) => {
        clearTimeout(pending.timer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
        console.log(`[lan] ${request.op} ${outcome} in ${Date.now() - started}ms`);
      };
      const onAbort = () => {
        this.post({ type: 'cancel', id });
        pending.reject(new LanError('failed', 'cancelled'));
      };
      const pending: Pending = {
        request,
        waitMs: waitFor(request),
        timer: setTimeout(() => {}, 0),
        resolve: (value) => {
          settle('ok');
          resolve(value);
        },
        reject: (err) => {
          settle(err.code);
          reject(err);
        },
      };
      this.pending.set(id, pending);
      this.arm(id, pending, pending.waitMs);
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort);
      this.post({ type: 'request', id, ...request });
    });
  }

  post(message: LanServerMessage): void {
    this.connection?.send(JSON.stringify(message));
  }

  sendFrame(bytes: Uint8Array): void {
    this.connection?.send(bytes);
  }

  private arm(id: string, p: Pending, ms: number): void {
    clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      this.post({ type: 'cancel', id });
      p.reject(
        changesSomething(p.request)
          ? new LanError('unknown-outcome', 'the phone did not answer in time; the request may have been carried out')
          : new LanError('timeout', 'the phone did not answer in time'),
      );
    }, ms);
  }

  private lost(request: LanRequest): LanError {
    return changesSomething(request)
      ? new LanError('unknown-outcome', 'the connection to the phone was lost; the request may have been carried out')
      : new LanError('disconnected', 'the connection to the phone was lost');
  }
}
