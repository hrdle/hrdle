/**
 * What the server and the companion app on the phone say to each other over
 * `/ws/lan`, and which destinations either will consider.
 *
 * The app is written in Kotlin and cannot import this file.
 * `lan-fixtures.json` is what both test suites read, so a change here that the
 * app does not follow fails there.
 */

import { z } from 'zod';

export const LAN_PROTOCOL = 1;

export const LAN_LIMITS = {
  requestBody: 256 * 1024,
  responseBody: 4 * 1024 * 1024,
  httpTimeoutMs: { default: 10_000, max: 20_000 },
  scanMs: { default: 5_000, max: 15_000 },
  /** What the phone gets to find itself in. */
  locationMs: 15_000,
  /** What the phone gets for a fresh guess at the activity. */
  activityMs: 12_000,
  accelMs: { min: 1_000, max: 30_000 },
  speaker: {
    /** Until sound comes out. Longer than this and it is still loading. */
    startMs: 15_000,
    /** Until the phone has made speech of the text. */
    sayMs: 60_000,
    /** Android's own limit on one text to speak. */
    text: 4000,
  },
  alert: {
    /** Until Android lists the notification as shown. */
    showMs: 5_000,
    title: 100,
    text: 1000,
  },
  /** With the longest HTTP request, still under the server's 120 s idle limit. */
  approvalMs: 90_000,
  concurrent: 4,
  forwards: 4,
  streamsPerForward: 8,
  idleMinutes: { default: 10, min: 1, max: 60 },
  /** How long a forward outlives the phone's connection. */
  reconnectMs: 120_000,
  /** Bytes one side may send on a stream before the other says it took them. */
  streamWindow: 256 * 1024,
  frameData: 32 * 1024,
} as const;

export type LanErrorCode =
  | 'not-connected'
  | 'disconnected'
  | 'busy'
  | 'invalid'
  | 'address-not-allowed'
  | 'name-not-found'
  | 'no-wifi'
  | 'route-not-wifi'
  | 'denied'
  | 'approval-timeout'
  | 'connect-failed'
  | 'timeout'
  | 'unknown-outcome'
  | 'port-in-use'
  /** Sharing the location is switched off in the app. */
  | 'location-off'
  /** Android has not been told to let the app know the location. */
  | 'location-denied'
  /** Android keeps the location from a service it started by itself. */
  | 'location-background'
  /** Sharing the activity is switched off in the app. */
  | 'activity-off'
  /** Android has not been told to let the app know the activity. */
  | 'activity-denied'
  /** Nothing reported yet, or no Google Play services to report it. */
  | 'no-activity'
  /** The phone looked and found no position. */
  | 'no-location'
  /** Playing sound is switched off in the app. */
  | 'speaker-off'
  /** Alerts are switched off in the app. */
  | 'alert-off'
  /** Android does not let the app show them. */
  | 'alert-denied'
  | 'cannot-play'
  | 'nothing-playing'
  /** The phone has no voice for the language. */
  | 'no-voice'
  | 'app-too-old'
  | 'failed';

// ── Destinations ──

export type LanHostVerdict = { ok: true; kind: 'ip' | 'local-name' } | { ok: false };

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const LOCAL_NAME = /^[a-z0-9_]([a-z0-9_-]{0,62})(\.[a-z0-9_]([a-z0-9_-]{0,62}))*\.local$/i;

/**
 * RFC 1918, IPv4 link-local, and `.local` names. Tailscale's 100.64/10 is
 * private too and deliberately absent: it is not the LAN the phone is on.
 */
export function lanHostVerdict(host: string): LanHostVerdict {
  const m = IPV4.exec(host);
  if (m) {
    const octets = m.slice(1).map(Number);
    if (octets.some((o, i) => o > 255 || String(o) !== m[i + 1])) return { ok: false };
    const [a, b, , d] = octets;
    const inRange = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
    return inRange && d !== 255 ? { ok: true, kind: 'ip' } : { ok: false };
  }
  return host.length <= 253 && LOCAL_NAME.test(host) ? { ok: true, kind: 'local-name' } : { ok: false };
}

/** The URL as it will be sent, or null for one that is never relayed. */
export function lanUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (!lanHostVerdict(url.hostname).ok) return null;
  url.hash = '';
  return url.href;
}

// ── Requests, as the CLI sends them and as the phone receives them ──

const base64 = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);

/** Set by the HTTP client itself: a second one would let the text on the
 *  approval screen and what the device acts on disagree. */
const OWNED_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'expect',
  'te',
  'trailer',
  'proxy-connection',
]);

const HeaderSchema = z.tuple([
  z
    .string()
    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/)
    .refine((name) => !OWNED_HEADERS.has(name.toLowerCase()), 'this header cannot be set'),
  z.string().max(8192).regex(/^[\t\x20-\x7e]*$/, 'header values are ASCII'),
]);

export const LanHttpParamsSchema = z.object({
  method: z.string().regex(/^[A-Z]{1,20}$/).refine((m) => m !== 'CONNECT' && m !== 'TRACE', 'method not allowed'),
  url: z
    .string()
    .max(8192)
    .transform((raw, ctx) => {
      const url = lanUrl(raw);
      if (url) return url;
      ctx.addIssue({ code: 'custom', message: 'the URL must be http(s) to a private IPv4 address or a .local name' });
      return z.NEVER;
    }),
  headers: z.array(HeaderSchema).max(50).default([]),
  body: base64.max(Math.ceil(LAN_LIMITS.requestBody / 3) * 4).optional(),
  timeoutMs: z.number().int().min(100).max(LAN_LIMITS.httpTimeoutMs.max).default(LAN_LIMITS.httpTimeoutMs.default),
  insecure: z.boolean().default(false),
}).refine((p) => p.body === undefined || (p.method !== 'GET' && p.method !== 'HEAD'), 'GET and HEAD take no body');
export type LanHttpParams = z.infer<typeof LanHttpParamsSchema>;

export const LanScanParamsSchema = z.object({
  durationMs: z.number().int().min(1000).max(LAN_LIMITS.scanMs.max).default(LAN_LIMITS.scanMs.default),
});
export type LanScanParams = z.infer<typeof LanScanParamsSchema>;

export const LanForwardParamsSchema = z.object({
  host: z.string().refine((h) => lanHostVerdict(h).ok, 'the host must be a private IPv4 address or a .local name'),
  port: z.number().int().min(1).max(65535),
  localPort: z.number().int().min(1024).max(65535).optional(),
  idleMinutes: z
    .number()
    .int()
    .min(LAN_LIMITS.idleMinutes.min)
    .max(LAN_LIMITS.idleMinutes.max)
    .default(LAN_LIMITS.idleMinutes.default),
});
export type LanForwardParams = z.infer<typeof LanForwardParamsSchema>;

/** What `hrdle speaker` asks for. `source` is an absolute path or an http(s) URL. */
export const SpeakerCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('play'), source: z.string().min(1).max(8192), title: z.string().min(1).max(200).optional() }),
  z.object({
    action: z.literal('say'),
    text: z.string().trim().min(1).max(LAN_LIMITS.speaker.text),
    lang: z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'the language is a tag such as ja or en-US').optional(),
  }),
  z.object({ action: z.literal('volume'), percent: z.number().int().min(0).max(100) }),
  z.object({ action: z.enum(['pause', 'resume', 'stop', 'status']) }),
]);
export type SpeakerCommand = z.infer<typeof SpeakerCommandSchema>;

/**
 * The same as the phone receives it. It is given the id of what this server
 * will hand it and never a URL: one it opened by itself would reach the LAN
 * without the approval `http` asks for.
 */
export type SpeakerAsk =
  | { action: 'play'; audio: string; title: string; live: boolean }
  | Exclude<SpeakerCommand, { action: 'play' }>;

/** What `hrdle alert` asks for: a notification that interrupts. */
export const AlertCommandSchema = z.object({
  title: z.string().trim().min(1).max(LAN_LIMITS.alert.title).optional(),
  text: z.string().trim().min(1).max(LAN_LIMITS.alert.text),
});
export type AlertCommand = z.infer<typeof AlertCommandSchema>;

export const SPEAKER_AUDIO_PATH = '/ws/lan/audio/';

export type LanRequest =
  | { op: 'info'; params: Record<string, never> }
  | { op: 'scan'; params: LanScanParams }
  | { op: 'activity'; params: { timeoutMs: number; accelMs: number } }
  | { op: 'location'; params: { timeoutMs: number } }
  | { op: 'speaker'; params: SpeakerAsk & { timeoutMs: number } }
  | { op: 'alert'; params: AlertCommand & { timeoutMs: number } }
  | { op: 'http'; params: LanHttpParams }
  | { op: 'forward'; params: { forwardId: string; host: string; port: number; idleMinutes: number } };

// ── Results ──

export const LanInfoSchema = z.object({
  /** Null when the phone is not on Wi-Fi. */
  wifi: z
    .object({
      ssid: z.string().nullable(),
      /** Why `ssid` is null. */
      ssidReason: z.string().optional(),
      address: z.string(),
      prefixLength: z.number(),
      gateway: z.string().nullable(),
    })
    .nullable(),
});
export type LanInfo = z.infer<typeof LanInfoSchema>;

export const LanScanSchema = z.object({
  devices: z.array(
    z.object({
      ip: z.string(),
      names: z.array(z.string()),
      services: z.array(z.object({ type: z.string(), name: z.string(), port: z.number() })),
      ssdp: z.array(z.object({ type: z.string(), server: z.string(), location: z.string() })),
    }),
  ),
});
export type LanScan = z.infer<typeof LanScanSchema>;

const PHONE_ACTIVITIES = ['still', 'walking', 'running', 'cycling', 'vehicle', 'on-foot', 'unknown'] as const;
export type PhoneActivity = (typeof PHONE_ACTIVITIES)[number];
const activity = z.enum(PHONE_ACTIVITIES).catch('unknown');

/** How the phone is moving. A position is never part of it. */
export const LanActivitySchema = z.object({
  /** What Android last reported a change to. Absent when it has not since the
   *  app began listening. It comes without a confidence. */
  current: z.object({ activity, since: z.number() }).optional(),
  /** What the phone made of its sensors when asked. Absent when it gave no
   *  answer in time, as one that has been lying still for long does. */
  guess: z.object({ activity, confidence: z.number().min(0).max(100) }).optional(),
  /** Oldest first. */
  changes: z.array(z.object({ activity, at: z.number() })).max(100),
  /** The length of the acceleration in m/s2; `rms` and `peak` are around `mean`,
   *  which is gravity. */
  accel: z
    .object({ samples: z.number(), durationMs: z.number(), mean: z.number(), rms: z.number(), peak: z.number() })
    .optional(),
  /** Why only `accel` was given. */
  missing: z.string().max(64).optional(),
});
export type LanActivity = z.infer<typeof LanActivitySchema>;

/** A position on the phone, from whichever of its apps. */
export const PhoneFixSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  /** Horizontal accuracy in meters, when the phone gave one. */
  accuracy: z.number().min(0).max(1_000_000).optional(),
  /** Meters per second, when the phone could tell. */
  speed: z.number().min(0).max(1_000).optional(),
  /** When the phone took the fix (Unix ms), when it said. */
  capturedAt: z.number().int().positive().optional(),
});
export type PhoneFix = z.infer<typeof PhoneFixSchema>;

export const SpeakerStateSchema = z.object({
  /** `waiting`: a call, another app or speech has the sound for now. */
  state: z.enum(['idle', 'loading', 'playing', 'waiting', 'paused']),
  title: z.string().nullable(),
  /** Without an end, as a radio is. */
  live: z.boolean(),
  positionMs: z.number().optional(),
  durationMs: z.number().optional(),
  /** The phone's media volume in percent, which has fewer steps than that. */
  volume: z.number(),
  /** Reading a text aloud. */
  speaking: z.boolean(),
  /** Why the last thing played ended early. */
  error: z.string().optional(),
});
export type SpeakerState = z.infer<typeof SpeakerStateSchema>;

/** The notification is on the phone. Whether anyone looked is not known. */
export const AlertResultSchema = z.object({
  /** What keeps it from being noticed: `dnd`, `silent`, `channel`, or one a
   *  newer app knows. */
  muted: z.array(z.string().max(64)).max(8),
});
export type AlertResult = z.infer<typeof AlertResultSchema>;

export const LanHttpResultSchema = z.object({
  status: z.number(),
  statusText: z.string(),
  ip: z.string(),
  headers: z.array(z.tuple([z.string(), z.string()])),
  body: base64,
  truncated: z.boolean(),
});
export type LanHttpResult = z.infer<typeof LanHttpResultSchema>;

export const LanForwardResultSchema = z.object({ ip: z.string() });

/** An open forward, as `/api/lan/forwards` lists it. */
export interface LanForward {
  id: string;
  localPort: number;
  host: string;
  ip: string;
  port: number;
  idleMinutes: number;
  connections: number;
}

// ── Messages ──

export type LanServerMessage =
  | { type: 'welcome'; protocol: number; server: string }
  | ({ type: 'request'; id: string } & LanRequest)
  | { type: 'cancel'; id: string }
  | { type: 'forward-close'; forwardId: string };

export const LanAppMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    protocol: z.number(),
    appVersion: z.string().max(100),
    /** Forwards the app still holds from before a dropped connection. */
    forwards: z.array(z.string().max(64)).max(16),
  }),
  z.object({ type: z.literal('awaiting-approval'), id: z.string().max(64) }),
  z.object({
    type: z.literal('result'),
    id: z.string().max(64),
    value: z.unknown().optional(),
    error: z.object({ code: z.string().max(64), message: z.string().max(1000) }).optional(),
  }),
  z.object({ type: z.literal('forward-close'), forwardId: z.string().max(64), reason: z.string().max(200) }),
]);
export type LanAppMessage = z.infer<typeof LanAppMessageSchema>;

// ── Forwarded bytes ──

/** One byte of kind, four of stream id (big-endian), then the payload. */
export const LAN_FRAME = {
  /** Server to app. Payload: the forward's id. */
  open: 1,
  data: 2,
  /** This side will send no more. */
  fin: 3,
  reset: 4,
  /** Payload: how many more bytes the other side may send, as a u32. */
  window: 5,
} as const;

export interface LanFrame {
  kind: number;
  stream: number;
  payload: Uint8Array;
}

export function encodeLanFrame(kind: number, stream: number, payload: Uint8Array = new Uint8Array()): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = kind;
  new DataView(out.buffer).setUint32(1, stream);
  out.set(payload, 5);
  return out;
}

export function decodeLanFrame(bytes: Uint8Array): LanFrame | null {
  if (bytes.length < 5) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { kind: bytes[0], stream: view.getUint32(1), payload: bytes.subarray(5) };
}

export function windowPayload(credit: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, credit);
  return out;
}
