/**
 * `/api/lan`: the LAN the phone is on, reached through the companion app.
 *
 * Behind the password like the rest of the API. The app itself comes in by
 * `/ws/lan`, on the token `POST /pair` gives it.
 */

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ServerWebSocket } from 'bun';
import type { z } from 'zod';
import {
  AlertCommandSchema,
  AlertResultSchema,
  LAN_LIMITS,
  LanActivitySchema,
  type LanErrorCode,
  LanForwardParamsSchema,
  LanHttpParamsSchema,
  LanHttpResultSchema,
  LanInfoSchema,
  LanScanParamsSchema,
  LanScanSchema,
  type SpeakerAsk,
  SpeakerCommandSchema,
  SpeakerStateSchema,
} from '../../../shared/lan';
import { lanForwards, lanRelay } from '../services/lan';
import { type LanConnection, LanError, NOT_CONNECTED } from '../services/lan-relay';
import { speakerAudio } from '../services/speaker-audio';
import { issueLanToken, lanPaired, revokeLanToken } from '../services/lan-token';

const lan = new Hono();

const STATUS: Partial<Record<LanErrorCode, ContentfulStatusCode>> = {
  invalid: 400,
  'address-not-allowed': 400,
  denied: 403,
  'activity-off': 403,
  'activity-denied': 403,
  'speaker-off': 403,
  'alert-off': 403,
  'alert-denied': 403,
  'nothing-playing': 409,
  'port-in-use': 409,
  busy: 429,
  'not-connected': 503,
  timeout: 504,
  'approval-timeout': 504,
};

async function answer(c: Context, work: () => Promise<unknown>) {
  try {
    return c.json(await work());
  } catch (err) {
    if (err instanceof LanError) return c.json({ code: err.code, error: err.message }, STATUS[err.code] ?? 502);
    console.error('[lan] request failed:', err);
    return c.json({ code: 'failed', error: 'the phone sent an answer that could not be read' }, 502);
  }
}

async function params<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (parsed.success) return parsed.data;
  throw new LanError('invalid', parsed.error.issues[0]?.message ?? 'invalid request');
}

lan.use('*', bodyLimit({ maxSize: 1024 * 1024 }));

lan.get('/', async (c) => c.json({ paired: await lanPaired(), ...lanRelay.status(), forwards: lanForwards.list() }));

lan.post('/pair', async (c) => {
  const token = await issueLanToken();
  lanRelay.disconnect('another phone was paired');
  return c.json({ token });
});

lan.delete('/pair', async (c) => {
  await revokeLanToken();
  lanRelay.disconnect('unpaired');
  return c.json({ ok: true });
});

lan.get('/info', (c) =>
  answer(c, async () => LanInfoSchema.parse(await lanRelay.request({ op: 'info', params: {} }, c.req.raw.signal))),
);

/** `?accelMs=`: also read the accelerometer for that long. */
lan.get('/activity', (c) =>
  answer(c, async () => {
    const accelMs = Number(c.req.query('accelMs') ?? 0);
    const { min, max } = LAN_LIMITS.accelMs;
    if (accelMs !== 0 && !(Number.isInteger(accelMs) && accelMs >= min && accelMs <= max)) {
      throw new LanError('invalid', `the accelerometer is read for ${min / 1000} to ${max / 1000} seconds`);
    }
    const request = { op: 'activity' as const, params: { timeoutMs: LAN_LIMITS.activityMs, accelMs } };
    return LanActivitySchema.parse(await lanRelay.request(request, c.req.raw.signal));
  }),
);

lan.post('/scan', (c) =>
  answer(c, async () => {
    const p = await params(c, LanScanParamsSchema);
    return LanScanSchema.parse(await lanRelay.request({ op: 'scan', params: p }, c.req.raw.signal));
  }),
);

lan.post('/http', (c) =>
  answer(c, async () => {
    const p = await params(c, LanHttpParamsSchema);
    return LanHttpResultSchema.parse(await lanRelay.request({ op: 'http', params: p }, c.req.raw.signal));
  }),
);

lan.post('/speaker', (c) =>
  answer(c, async () => {
    const command = await params(c, SpeakerCommandSchema);
    if (!lanRelay.status().connected) throw new LanError('not-connected', NOT_CONNECTED);
    const ask: SpeakerAsk =
      command.action === 'play' ? { action: 'play', ...(await speakerAudio.offer(command.source, command.title)) } : command;
    const timeoutMs = command.action === 'say' ? LAN_LIMITS.speaker.sayMs : LAN_LIMITS.speaker.startMs;
    try {
      return SpeakerStateSchema.parse(await lanRelay.request({ op: 'speaker', params: { ...ask, timeoutMs } }, c.req.raw.signal));
    } catch (err) {
      // The command was checked above, so this is an app that knows no speaker.
      if (!(err instanceof LanError) || err.code !== 'invalid') throw err;
      throw new LanError('app-too-old', 'the companion app is too old to play sound; it needs an update');
    }
  }),
);

lan.post('/alert', (c) =>
  answer(c, async () => {
    const command = await params(c, AlertCommandSchema);
    try {
      const request = { op: 'alert' as const, params: { ...command, timeoutMs: LAN_LIMITS.alert.showMs } };
      return AlertResultSchema.parse(await lanRelay.request(request, c.req.raw.signal));
    } catch (err) {
      // The command was checked above, so this is an app that knows no alert.
      if (!(err instanceof LanError) || err.code !== 'invalid') throw err;
      throw new LanError('app-too-old', 'the companion app is too old to show an alert; it needs an update');
    }
  }),
);

lan.post('/forwards', (c) =>
  answer(c, async () => lanForwards.open(await params(c, LanForwardParamsSchema), c.req.raw.signal)),
);

lan.delete('/forwards/:id', (c) =>
  lanForwards.close(c.req.param('id'), 'closed by request')
    ? c.json({ ok: true })
    : c.json({ code: 'invalid', error: 'no such forward' }, 404),
);

// ── /ws/lan ──

export interface LanSocketData {
  lan: true;
  connection?: LanConnection;
}

export function lanOpen(ws: ServerWebSocket<LanSocketData>): void {
  const connection: LanConnection = {
    send: (data) => {
      ws.send(data);
    },
    close: (code, reason) => ws.close(code, reason),
  };
  ws.data.connection = connection;
  console.log('[lan] companion app connected');
  lanRelay.attach(connection);
}

export function lanMessage(ws: ServerWebSocket<LanSocketData>, message: string | Buffer): void {
  if (ws.data.connection) lanRelay.receive(ws.data.connection, message);
}

export function lanClose(ws: ServerWebSocket<LanSocketData>, code: number): void {
  console.log(`[lan] companion app disconnected (code=${code})`);
  if (ws.data.connection) lanRelay.detach(ws.data.connection);
}

export { lan };
