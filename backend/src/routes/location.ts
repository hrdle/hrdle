import { Hono } from 'hono';
import { LAN_LIMITS, type LanErrorCode, PhoneFixSchema } from '../../../shared/lan';
import { requestGlassesLocation } from '../services/glasses-relay';
import { locationSharingEnabled } from '../services/glasses-settings';
import { lanRelay } from '../services/lan';
import { LanError } from '../services/lan-relay';
import { lanPaired } from '../services/lan-token';
import { dateFix, type LocationView, phoneLocation, viewFix } from '../services/phone-location';

/**
 * The phone's position, read by the main (`hrdle location`). Two apps on the
 * phone can give it. The companion app is asked first, since it answers without
 * being open on the screen; the glasses app only when that one gave nothing, so
 * the phone looks for itself once. Behind the password like the rest of the
 * API, since it says where the person is.
 */
const location = new Hono();

/** The glasses app gives `getAppLocation` 15 s; this covers that and the round trip. */
const WAIT_MS = 20_000;

/** `invalid` is an app from before it could be asked for this. */
export type CompanionOutcome = 'answered' | 'not-asked' | 'not-paired' | LanErrorCode;

/** `no-app`: it is not open on the phone. */
export type GlassesOutcome = 'answered' | 'not-asked' | 'sharing-off' | 'no-app' | 'timeout';

export interface LocationAnswer {
  /** Whether `location` was given in reply to this read. */
  current: boolean;
  location: (LocationView & { source: 'companion' | 'glasses' }) | null;
  companion: CompanionOutcome;
  glasses: GlassesOutcome;
}

export const locationRequestDeps = {
  paired: lanPaired,
  askCompanion: (): Promise<unknown> =>
    lanRelay.request({ op: 'location', params: { timeoutMs: LAN_LIMITS.locationMs } }),
  ask: (): number => requestGlassesLocation(),
  waitMs: WAIT_MS,
};

async function askCompanion(): Promise<{ outcome: CompanionOutcome; fix?: LocationView }> {
  if (!(await locationRequestDeps.paired())) return { outcome: 'not-paired' };
  try {
    const parsed = PhoneFixSchema.safeParse(await locationRequestDeps.askCompanion());
    if (!parsed.success) return { outcome: 'failed' };
    const now = Date.now();
    return { outcome: 'answered', fix: viewFix(dateFix(parsed.data, now), now) };
  } catch (err) {
    return { outcome: err instanceof LanError ? err.code : 'failed' };
  }
}

async function askGlasses(): Promise<GlassesOutcome> {
  if (!(await locationSharingEnabled())) return 'sharing-off';
  // Asking before waiting is safe: the reply comes over HTTP, never within this call.
  if (locationRequestDeps.ask() === 0) return 'no-app';
  return (await phoneLocation.nextFix(locationRequestDeps.waitMs)) ? 'answered' : 'timeout';
}

function lastFromGlasses(): LocationAnswer['location'] {
  const fix = phoneLocation.latest();
  return fix && { ...fix, source: 'glasses' };
}

async function askPhone(): Promise<LocationAnswer> {
  const { outcome: companion, fix } = await askCompanion();
  if (fix) return { current: true, location: { ...fix, source: 'companion' }, companion, glasses: 'not-asked' };
  const glasses = await askGlasses();
  return { current: glasses === 'answered', location: lastFromGlasses(), companion, glasses };
}

let pending: Promise<LocationAnswer> | null = null;

location.get('/', async (c) => {
  if (c.req.query('cached') !== undefined) {
    const answer: LocationAnswer = {
      current: false,
      location: lastFromGlasses(),
      companion: 'not-asked',
      glasses: 'not-asked',
    };
    return c.json(answer);
  }
  // Two reads at once share one request, so the phone takes one fix.
  pending ??= askPhone().finally(() => {
    pending = null;
  });
  return c.json(await pending);
});

/**
 * The glasses app's reply. Refused while its sharing is off, so the switch
 * holds against an app that has not heard about it yet. The answer carries no
 * coordinates back.
 */
location.put('/', async (c) => {
  if (!(await locationSharingEnabled())) return c.json({ error: 'location sharing is off' }, 409);
  const parsed = PhoneFixSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message || 'invalid location' }, 400);
  const stored = phoneLocation.record(parsed.data);
  return c.json({ ok: true, capturedAt: stored.capturedAt });
});

export { location };
