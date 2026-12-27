import { afterEach, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { connect, createServer, type Socket } from 'node:net';
import {
  decodeLanFrame,
  encodeLanFrame,
  LAN_FRAME,
  LAN_LIMITS,
  LanActivitySchema,
  LanAppMessageSchema,
  LanForwardParamsSchema,
  LanHttpParamsSchema,
  LanHttpResultSchema,
  LanInfoSchema,
  lanHostVerdict,
  lanUrl,
  PhoneFixSchema,
  SpeakerStateSchema,
  windowPayload,
} from '../../../../shared/lan';
import fixtures from '../../../../shared/lan-fixtures.json';
import { LanForwards } from '../lan-forward';
import { LanError, LanRelay } from '../lan-relay';

const httpParams = (method = 'GET', timeoutMs = 100) => ({
  method,
  url: 'http://192.168.1.10/',
  headers: [],
  timeoutMs,
  insecure: false,
});

type Sent = { type: string; id?: string; op?: string; forwardId?: string; params?: { forwardId: string } };

/** The app's end of the socket, with the bytes of a stream looped back. */
class FakeApp {
  messages: Sent[] = [];
  private echo: { stream: number; payload: Uint8Array }[] = [];
  private credit: number = LAN_LIMITS.streamWindow;
  private finished: number | null = null;
  unacked = new Map<number, number>();
  maxUnacked = 0;
  closed: number | null = null;
  ack = true;
  onRequest: (m: Sent) => void = () => {};
  readonly connection = {
    send: (data: string | Uint8Array) => {
      if (typeof data === 'string') {
        const m = JSON.parse(data) as Sent;
        this.messages.push(m);
        if (m.type === 'request') this.onRequest(m);
      } else this.frame(new Uint8Array(data));
    },
    close: (code: number) => {
      this.closed = code;
    },
  };

  constructor(private readonly relay: LanRelay) {}

  hello(forwards: string[] = []) {
    this.relay.attach(this.connection);
    this.say({ type: 'hello', protocol: 1, appVersion: 'test', forwards });
    return this;
  }
  say(message: unknown) {
    this.relay.receive(this.connection, JSON.stringify(message));
  }
  private frame(bytes: Uint8Array) {
    const f = decodeLanFrame(bytes);
    if (!f) return;
    if (f.kind === LAN_FRAME.data) {
      const waiting = (this.unacked.get(f.stream) ?? 0) + f.payload.length;
      this.unacked.set(f.stream, waiting);
      this.maxUnacked = Math.max(this.maxUnacked, waiting);
      if (this.ack) this.echo.push({ stream: f.stream, payload: f.payload.slice() });
    }
    if (f.kind === LAN_FRAME.window) this.credit += Buffer.from(f.payload).readUInt32BE(0);
    if (f.kind === LAN_FRAME.fin) this.finished = f.stream;
    queueMicrotask(() => this.flush());
  }
  /** Sends back what the window allows, and only then takes more. */
  private flush() {
    while (this.echo.length > 0 && this.credit >= this.echo[0].payload.length) {
      const { stream, payload } = this.echo.shift() as { stream: number; payload: Uint8Array };
      this.credit -= payload.length;
      this.unacked.set(stream, (this.unacked.get(stream) ?? 0) - payload.length);
      this.relay.receive(this.connection, encodeLanFrame(LAN_FRAME.data, stream, payload));
      this.relay.receive(this.connection, encodeLanFrame(LAN_FRAME.window, stream, windowPayload(payload.length)));
    }
    if (this.finished === null || this.echo.length > 0) return;
    this.relay.receive(this.connection, encodeLanFrame(LAN_FRAME.fin, this.finished));
    this.finished = null;
  }
}

const code = (p: Promise<unknown>) => p.then(() => 'resolved', (e) => (e instanceof LanError ? e.code : `not a LanError: ${e}`));

describe('lan destinations', () => {
  test('takes private addresses and .local names only', () => {
    for (const h of fixtures.allowedHosts) expect([h, lanHostVerdict(h).ok]).toEqual([h, true]);
    for (const h of fixtures.refusedHosts) expect([h, lanHostVerdict(h).ok]).toEqual([h, false]);
    for (const u of fixtures.refusedUrls) expect([u, lanUrl(u)]).toEqual([u, null]);
  });

  test('an address written another way is judged as what it means', () => {
    expect(lanUrl('http://0x7f.1/')).toBeNull();
    expect(lanUrl('http://3232235786/')).toBe('http://192.168.1.10/');
  });

  test('refuses headers the client owns, line breaks, and a GET with a body', () => {
    const ok = (extra: object) => LanHttpParamsSchema.safeParse({ ...httpParams('POST'), ...extra }).success;
    expect(ok({ headers: [['X-Key', 'a']] })).toBe(true);
    expect(ok({ headers: [['Host', 'other']] })).toBe(false);
    expect(ok({ headers: [['X-Key', 'a\r\nHost: b']] })).toBe(false);
    expect(ok({ method: 'GET', body: 'b2s=' })).toBe(false);
    expect(ok({ method: 'CONNECT' })).toBe(false);
  });

  test('the shared samples are what the schemas read', () => {
    for (const m of fixtures.appMessages) expect(LanAppMessageSchema.safeParse(m).success).toBe(true);
    expect(LanInfoSchema.safeParse(fixtures.infoResult).success).toBe(true);
    expect(SpeakerStateSchema.parse(fixtures.speakerResult)).toEqual(fixtures.speakerResult as never);
    expect(PhoneFixSchema.parse(fixtures.locationResult)).toEqual(fixtures.locationResult);
    expect<unknown>(LanActivitySchema.parse(fixtures.activityResult)).toEqual(fixtures.activityResult);
    expect(LanHttpResultSchema.safeParse(fixtures.httpResult).success).toBe(true);
    for (const f of fixtures.frames) {
      const hex = Buffer.from(encodeLanFrame(f.kind, f.stream, Buffer.from(f.payloadHex, 'hex'))).toString('hex');
      expect(hex).toBe(f.hex);
    }
  });
});

describe('LanRelay', () => {
  test('refuses at once with no app, or one that has not said hello', async () => {
    const relay = new LanRelay('t');
    expect(await code(relay.request({ op: 'info', params: {} }))).toBe('not-connected');
    relay.attach(new FakeApp(relay).connection);
    expect(await code(relay.request({ op: 'info', params: {} }))).toBe('not-connected');
  });

  test('matches answers to requests by id', async () => {
    const relay = new LanRelay('t');
    const app = new FakeApp(relay).hello();
    const a = relay.request({ op: 'info', params: {} });
    const b = relay.request({ op: 'info', params: {} });
    const [ra, rb] = app.messages.filter((m) => m.type === 'request');
    app.say({ type: 'result', id: rb.id, value: 'b' });
    app.say({ type: 'result', id: ra.id, value: 'a' });
    expect(await Promise.all([a, b])).toEqual(['a', 'b']);
  });

  test('a lost connection leaves a POST unknown and a GET merely failed', async () => {
    const relay = new LanRelay('t');
    const app = new FakeApp(relay).hello();
    const post = code(relay.request({ op: 'http', params: httpParams('POST') }));
    const get = code(relay.request({ op: 'http', params: httpParams('GET') }));
    relay.detach(app.connection);
    expect(await post).toBe('unknown-outcome');
    expect(await get).toBe('disconnected');
  });

  test('passes on a refusal, and an abandoned request is cancelled on the phone', async () => {
    const relay = new LanRelay('t');
    const app = new FakeApp(relay).hello();
    const refused = code(relay.request({ op: 'http', params: httpParams('POST') }));
    app.say({ type: 'result', id: app.messages.at(-1)?.id, error: { code: 'denied', message: 'no' } });
    expect(await refused).toBe('denied');
    const abort = new AbortController();
    const abandoned = code(relay.request({ op: 'http', params: httpParams('POST') }, abort.signal));
    abort.abort();
    expect(await abandoned).toBe('failed');
    expect(app.messages.at(-1)?.type).toBe('cancel');
  });

  test('takes no more than its limit at once', async () => {
    const relay = new LanRelay('t');
    const app = new FakeApp(relay).hello();
    const held = Array.from({ length: LAN_LIMITS.concurrent }, () => code(relay.request({ op: 'info', params: {} })));
    expect(await code(relay.request({ op: 'info', params: {} }))).toBe('busy');
    relay.detach(app.connection);
    await Promise.all(held);
  });

  test('a newer connection replaces the older, which can say nothing more', () => {
    const relay = new LanRelay('t');
    const old = new FakeApp(relay).hello();
    new FakeApp(relay).hello();
    expect(old.closed).toBe(4000);
    relay.detach(old.connection);
    expect(relay.status().connected).toBe(true);
  });
});

describe('LanForwards', () => {
  const open: LanForwards[] = [];
  afterEach(() => {
    for (const f of open.splice(0)) f.closeAll('test over');
  });

  function setup(options = { reconnectMs: 40, minuteMs: 60_000 }) {
    const relay = new LanRelay('t');
    const forwards = new LanForwards(relay, options);
    relay.setForwards(forwards);
    open.push(forwards);
    const app = new FakeApp(relay);
    app.onRequest = (m) => queueMicrotask(() => app.say({ type: 'result', id: m.id, value: { ip: '192.168.1.20' } }));
    app.hello();
    return { relay, forwards, app };
  }
  const params = (extra = {}) => LanForwardParamsSchema.parse({ host: '192.168.1.20', port: 5555, ...extra });
  const dial = (port: number, host = '127.0.0.1') =>
    new Promise<Socket>((resolve, reject) => {
      const s = connect({ port, host, allowHalfOpen: true }, () => resolve(s));
      s.once('error', reject);
    });
  const ended = (s: Socket) =>
    new Promise<void>((resolve) => {
      s.on('error', () => {});
      s.on('end', () => resolve());
      s.on('close', () => resolve());
      s.resume();
    });

  test('carries megabytes both ways intact and passes on the end', async () => {
    const { forwards } = setup();
    const f = await forwards.open(params());
    const s = await dial(f.localPort);
    const sent = randomBytes(5 * 1024 * 1024);
    const got: Buffer[] = [];
    s.on('data', (d: Buffer) => got.push(d));
    const done = new Promise<void>((resolve) => s.on('end', resolve));
    s.end(sent);
    await done;
    expect(Buffer.concat(got).equals(sent)).toBe(true);
    await Bun.sleep(20);
    expect(forwards.list()[0].connections).toBe(0);
  });

  test('stops at the window when the app takes nothing', async () => {
    const { forwards, app } = setup();
    app.ack = false;
    const f = await forwards.open(params());
    const s = await dial(f.localPort);
    s.write(randomBytes(2 * 1024 * 1024));
    await Bun.sleep(100);
    expect(app.maxUnacked).toBe(LAN_LIMITS.streamWindow);
    s.destroy();
  });

  test('listens on loopback only', async () => {
    const { forwards } = setup();
    const f = await forwards.open(params());
    expect(await dial(f.localPort, '127.0.0.2').then(() => 'open', () => 'refused')).toBe('refused');
  });

  test('a taken port is refused before the person is asked', async () => {
    const { forwards, app } = setup();
    const taken = createServer().listen(0, '127.0.0.1');
    await new Promise((r) => taken.once('listening', r));
    const localPort = (taken.address() as { port: number }).port;
    expect(await code(forwards.open(params({ localPort })))).toBe('port-in-use');
    expect(app.messages.some((m) => m.type === 'request')).toBe(false);
    taken.close();
  });

  test('a refusal leaves nothing listening', async () => {
    const { forwards, app } = setup();
    app.onRequest = (m) => app.say({ type: 'result', id: m.id, error: { code: 'denied', message: 'no' } });
    expect(await code(forwards.open(params()))).toBe('denied');
    expect(forwards.list()).toEqual([]);
  });

  test('closes when nothing passes, a connection held open included', async () => {
    const { forwards, app } = setup({ reconnectMs: 40, minuteMs: 60 });
    const f = await forwards.open(params({ idleMinutes: 1 }));
    const s = await dial(f.localPort);
    await ended(s);
    expect(forwards.list()).toEqual([]);
    expect(app.messages.at(-1)).toMatchObject({ type: 'forward-close', forwardId: f.id });
  });

  test('outlives a short break, dropping the connections in it', async () => {
    const { relay, forwards, app } = setup();
    const f = await forwards.open(params());
    const s = await dial(f.localPort);
    await Bun.sleep(5);
    relay.detach(app.connection);
    await ended(s);
    app.hello([f.id, 'stale']);
    await Bun.sleep(80);
    expect(forwards.list().map((x) => x.id)).toEqual([f.id]);
    expect(app.messages.at(-1)).toMatchObject({ type: 'forward-close', forwardId: 'stale' });
  });

  test('ends when the phone stays away, or comes back without it', async () => {
    const a = setup();
    await a.forwards.open(params());
    a.relay.detach(a.app.connection);
    await Bun.sleep(80);
    expect(a.forwards.list()).toEqual([]);
    const b = setup();
    await b.forwards.open(params());
    b.relay.detach(b.app.connection);
    b.app.hello([]);
    expect(b.forwards.list()).toEqual([]);
  });

  test('takes no more forwards than its limit, those being approved included', async () => {
    const { forwards } = setup();
    const results = await Promise.all(Array.from({ length: LAN_LIMITS.forwards + 1 }, () => code(forwards.open(params()))));
    expect(results.filter((r) => r === 'busy')).toHaveLength(1);
  });
});
