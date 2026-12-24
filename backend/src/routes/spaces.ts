import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type Context, Hono } from 'hono';
import { IDENTITY } from '../../../shared/identity';
import { isAuthRequired } from '../middleware/auth';
import { loadMainSettings, mainAvailable, resolveMainFolder } from '../services/main-settings';
import {
  cookieValue,
  expiredSessionCookie,
  getSpaceOrigin,
  isOwnAddress,
  issueSession,
  redeemTicket,
  safeNext,
  sessionCookie,
  validSession,
} from '../services/spaces/space-auth';
import { SPACE_NAME, spaceHost } from '../services/spaces/space-host';

/**
 * A space's pages and API, on the port spaces are served from
 * (`services/spaces/space-auth.ts` says why they have one).
 *
 * The page keeps `sandbox` - no navigating the app's window away, no plugins -
 * with `allow-same-origin`, because its origin is now its own and is what its
 * `fetch` needs in order to carry the login cookie. The app's own origin is
 * the other port's, so the page still cannot read the app's storage or token.
 */
const SANDBOX =
  'sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads';

type Env = { Bindings: { ip?: string } };

export const spaces = new Hono<Env>();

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

function allowed(c: Context<Env>): boolean {
  if (!isAuthRequired()) return true;
  if (isOwnAddress(c.env?.ip)) return true;
  return validSession(cookieValue(c.req.header('cookie') ?? null));
}

const NEEDS_APP = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Open it from the app</title>
<p style="font:16px system-ui;margin:2em">This space opens from ${IDENTITY.productName}: sign in there and open it from the spaces list.</p>`;

// A ticket from the app, traded for the cookie, then on to the space.
spaces.get('/_auth', (c) => {
  const next = safeNext(c.req.query('next'));
  if (!next) return c.text('Bad request', 400);
  if (!isAuthRequired() || validSession(cookieValue(c.req.header('cookie') ?? null))) return c.redirect(next, 302);
  if (!redeemTicket(c.req.query('t') ?? '')) return c.html(NEEDS_APP, 401);
  return new Response(null, {
    status: 302,
    headers: { Location: next, 'Set-Cookie': sessionCookie(issueSession()), 'Cache-Control': 'no-store' },
  });
});

// The app logging out, from its own origin or a peer's. Only an answer from this
// origin can clear what its spaces stored, and it needs no login: it touches
// nothing but the browser that asks.
spaces.post('/_logout', () =>
  new Response(null, {
    status: 204,
    headers: { 'Set-Cookie': expiredSessionCookie(), 'Clear-Site-Data': '"storage", "cache"', 'Cache-Control': 'no-store' },
  }),
);

spaces.all('/spaces/:name', (c) => c.redirect(`${c.req.path}/`, 308));

spaces.all('/spaces/:name/*', async (c) => {
  if (!allowed(c)) return c.html(NEEDS_APP, 401);
  const name = c.req.param('name');
  const dir = await spaceDir(name);
  if (!dir) return c.text('No such space', 404);

  const prefix = `/spaces/${name}`;
  const path = c.req.path.slice(prefix.length) || '/';
  const upstream = await spaceHost.fetch(name, dir, c.req.raw, path);
  const headers = new Headers(upstream.headers);
  headers.set('Content-Security-Policy', SANDBOX);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'same-origin');
  const location = headers.get('Location');
  // An app that redirects to "/x" means its own "/x".
  if (location?.startsWith('/') && !location.startsWith('//')) headers.set('Location', `${prefix}${location}`);
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
});

/**
 * `/spaces/...` arriving at the app's port, which is what every link the main
 * writes points at. This machine itself is answered here (the main's `curl`
 * after a change, which knows only the app's URL); anyone else is sent to the
 * spaces port, where the login is.
 */
export function spacesOnAppPort(req: Request, ip: string | undefined): Response | Promise<Response> {
  if (isOwnAddress(ip)) return spaces.fetch(req, { ip });
  const origin = getSpaceOrigin();
  if (!origin) return new Response('Spaces are not being served', { status: 503 });
  const url = new URL(req.url);
  return Response.redirect(`${origin}${url.pathname}${url.search}`, 307);
}
