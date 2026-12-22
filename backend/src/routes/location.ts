import { Hono } from 'hono';
import { z } from 'zod';
import { requestGlassesLocation } from '../services/glasses-relay';
import { locationSharingEnabled } from '../services/glasses-settings';
import { phoneLocation } from '../services/phone-location';

/**
 * The phone's position: read by the main (`hrdle location`), which asks the
 * glasses app for a fix and waits for it; written by the app in reply. Behind
 * the password like the rest of the API, since it says where the person is.
 */
const location = new Hono();

/** The app gives `getAppLocation` 15 s; this covers that and the round trip. */
const WAIT_MS = 20_000;

/** What became of asking the phone: it answered, nothing was there to ask
 *  (the app is not open on the phone), it did not answer in time, or it was
 *  not asked (`?cached`, or sharing is off). */
export type LocationRequestOutcome = 'answered' | 'no-app' | 'timeout' | 'not-asked';

export const locationRequestDeps = {
  ask: (): number => requestGlassesLocation(),
  waitMs: WAIT_MS,
};

let pending: Promise<LocationRequestOutcome> | null = null;

/** Two reads at once share one request, so the phone takes one fix. */
function askPhone(): Promise<LocationRequestOutcome> {
  if (pending) return pending;
  // Asking before waiting is safe: the reply comes over HTTP, never within this call.
  if (locationRequestDeps.ask() === 0) return Promise.resolve('no-app');
  pending = phoneLocation
    .nextFix(locationRequestDeps.waitMs)
    .then((arrived): LocationRequestOutcome => (arrived ? 'answered' : 'timeout'))
    .finally(() => {
      pending = null;
    });
  return pending;
}

const FixSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(1_000_000).optional(),
  capturedAt: z.number().int().positive().optional(),
});

location.get('/', async (c) => {
  const sharing = await locationSharingEnabled();
  const request: LocationRequestOutcome =
    sharing && c.req.query('cached') === undefined ? await askPhone() : 'not-asked';
  return c.json({ sharing, request, location: phoneLocation.latest() });
});

/**
 * Refused while sharing is off, so the switch holds against an app that has
 * not heard about it yet. The answer carries no coordinates back.
 */
location.put('/', async (c) => {
  if (!(await locationSharingEnabled())) return c.json({ error: 'location sharing is off' }, 409);
  const parsed = FixSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message || 'invalid location' }, 400);
  const stored = phoneLocation.record(parsed.data);
  return c.json({ ok: true, capturedAt: stored.capturedAt });
});

export { location };
