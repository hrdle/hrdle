import { Hono } from 'hono';
import { invalidateDashboardCache } from './dashboard';
import { installIntegrationIssues } from '../services/herdr-integrations';

export const herdr = new Hono();

/**
 * Bring this machine's missing agent integrations up to date. Driven by the
 * dashboard's button; installing only rewrites the agents' own hook and
 * plugin files.
 */
herdr.post('/integrations/install', async (c) => {
  const result = await installIntegrationIssues();
  for (const f of result.failed) console.error(`[integrations] ${f.target}: ${f.error}`);
  invalidateDashboardCache();
  return c.json(result);
});
