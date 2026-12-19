import { Hono } from 'hono';
import { z } from 'zod';
import { locationSharingEnabled } from '../services/glasses-settings';
import { phoneLocation } from '../services/phone-location';

/**
 * The phone's last position: written by the glasses app, read by the main
 * (`hrdle location`). Behind the password like the rest of the API, since it
 * says where the person is.
 */
const location = new Hono();

const FixSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(1_000_000).optional(),
  capturedAt: z.number().int().positive().optional(),
});

location.get('/', async (c) => {
  return c.json({ sharing: await locationSharingEnabled(), location: phoneLocation.latest() });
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
