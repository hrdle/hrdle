import { Hono } from 'hono';
import { invalidateDashboardCache } from './dashboard';
import { rexUpdater } from '../services/rex/rex-update';
import { rexVersionService } from '../services/rex/rex-version';

export const rex = new Hono();

/** Answers 202 and keeps working; the outcome is read from `/apply-status`. */
rex.post('/apply-update', async (c) => {
  const status = await rexVersionService.getStatus();
  if (!status?.canApply) return c.json({ error: 'Rex cannot be updated from here' }, 409);
  if (!status.updateAvailable && !status.restartNeeded) return c.json({ error: 'Rex is up to date' }, 409);
  if (!rexUpdater.start(status.updateAvailable === true)) return c.json({ error: 'an update is already running' }, 409);
  invalidateDashboardCache();
  return c.json({ started: true }, 202);
});

rex.get('/apply-status', (c) => {
  const s = rexUpdater.status();
  if (!s.applying) invalidateDashboardCache();
  return c.json(s);
});
