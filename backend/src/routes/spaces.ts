import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Hono } from 'hono';
import { loadMainSettings, mainAvailable, resolveMainFolder } from '../services/main-settings';
import { SPACE_NAME, spaceHost } from '../services/spaces/space-host';

/**
 * A space's pages and API, under hrdle's own origin but kept out of it.
 *
 * `sandbox` without `allow-same-origin` gives the page an opaque origin: it
 * cannot read hrdle's storage or cookies, and its own requests arrive as
 * cross-origin (`Origin: null`), which the CORS headers here let through. That
 * is the isolation a second port would have given, without opening one.
 */
const SANDBOX = 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export const spaces = new Hono();

async function spaceDir(name: string): Promise<string | null> {
  if (!mainAvailable() || !SPACE_NAME.test(name)) return null;
  const settings = await loadMainSettings();
  if (!settings.enabled) return null;
  const folder = resolveMainFolder(settings.folder);
  if (!folder) return null;
  const dir = join(folder, 'spaces', name);
  try {
    await stat(join(dir, 'app.ts'));
    return dir;
  } catch {
    return null;
  }
}

spaces.all('/:name', (c) => c.redirect(`${c.req.path}/`, 308));

spaces.all('/:name/*', async (c) => {
  const name = c.req.param('name');
  const dir = await spaceDir(name);
  if (!dir) return c.text('No such space', 404);
  if (c.req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  const prefix = `/spaces/${name}`;
  const path = c.req.path.slice(prefix.length) || '/';
  const upstream = await spaceHost.fetch(name, dir, c.req.raw, path);
  const headers = new Headers(upstream.headers);
  headers.set('Content-Security-Policy', SANDBOX);
  headers.set('X-Content-Type-Options', 'nosniff');
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  const location = headers.get('Location');
  // An app that redirects to "/x" means its own "/x".
  if (location?.startsWith('/') && !location.startsWith('//')) headers.set('Location', `${prefix}${location}`);
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
});
