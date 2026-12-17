/**
 * A URL a media element can fetch on a server that asks for a password.
 *
 * `<video src>` sends no Authorization header, and fetching the file with one
 * into a blob reads all of it before the first frame, which is what streaming
 * over mobile data is meant to avoid. So the app, already logged in, asks for a
 * ticket and puts it in the URL. A ticket opens one file on one server and
 * nothing else, so a URL that ends up in a log or a share sheet is worth that
 * file until it expires; the login token in its place would be worth the API.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import { conditionalAuthMiddleware, getJwtSecret, isAuthRequired } from '../middleware/auth';

export const MEDIA_TICKET_PARAM = 'ticket';

/** A player asks for more bytes for as long as it is open, hours after it started. */
const TICKET_MS = 6 * 60 * 60 * 1000;

/** The raw route here, or a peer's through the proxy. Nothing else takes a ticket. */
const RAW_PATHNAME = /^\/api\/(?:peers\/[^/]+\/)?files\/raw$/;

function sign(expires: string, pathname: string, path: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(JSON.stringify(['media-ticket', expires, pathname, path]))
    .digest('base64url');
}

/** A ticket for the file a raw URL names, or null when it is not a raw URL. */
export function issueMediaTicket(url: string, secret = getJwtSecret(), now = Date.now()): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url, 'http://localhost');
  } catch {
    return null;
  }
  const path = parsed.searchParams.get('path');
  if (!path || !RAW_PATHNAME.test(parsed.pathname)) return null;
  const expires = String(now + TICKET_MS);
  return `${expires}.${sign(expires, parsed.pathname, path, secret)}`;
}

export function validMediaTicket(
  request: { method: string; url: string },
  secret = getJwtSecret(),
  now = Date.now(),
): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  const { pathname, searchParams } = new URL(request.url);
  const ticket = searchParams.get(MEDIA_TICKET_PARAM);
  if (!ticket || !RAW_PATHNAME.test(pathname)) return false;
  // The route reads one `path`; a second one is a request nobody here makes.
  const paths = searchParams.getAll('path');
  if (paths.length !== 1) return false;
  const [expires, signature, ...rest] = ticket.split('.');
  if (!expires || !signature || rest.length > 0 || !(Number(expires) > now)) return false;
  const expected = Buffer.from(sign(expires, pathname, paths[0], secret));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** The password check for the file routes, met by a ticket as well as by the token. */
export const fileAuthMiddleware = createMiddleware(async (c, next) => {
  if (isAuthRequired() && validMediaTicket(c.req.raw)) return next();
  return conditionalAuthMiddleware(c, next);
});
