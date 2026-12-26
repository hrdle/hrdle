/**
 * The password check for all of `/api`, and the only list of what goes without
 * it. A route added without a line here asks for the password.
 */

import { createMiddleware } from 'hono/factory';
import { matchedRoutes } from 'hono/route';
import { fileAuthMiddleware } from '../services/media-ticket';

/**
 * `METHOD /path`, the path spelled as the route is registered, prefix included.
 *
 * A handler listed here must not call `next()` into another route: that one
 * would run without the check.
 */
export const ROUTES_WITHOUT_PASSWORD: ReadonlySet<string> = new Set([
  // What a browser needs before it has a token. The last two check it themselves.
  'GET /api/auth/required',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'GET /api/auth/me',

  // An <img> carries no token. The name stands in for it: a hash, or random for
  // an upload. Uploading one is not here.
  'GET /api/images/:filename',
  'GET /api/images/peer/:peerId/:filename',

  // For an agent's hook posting from outside, which has no token to send.
  'POST /api/notify',

  // Neither `hrdle glasses` nor the glasses app, which dismisses, sends a
  // token. Only the posts: `GET /api/glasses/relay` would hand out every
  // question and notice pending, which is the wearer's own text.
  'POST /api/glasses/relay',
  'POST /api/glasses/relay/:id/dismiss',

  // A service worker re-subscribing after a push service rotates an endpoint
  // cannot read the token out of localStorage, and a subscription that cannot
  // be renewed goes silently dead. It is refused unless it names an endpoint
  // already stored, so it only refreshes a device that was authenticated once.
  'POST /api/push/renew',

  // A frame cannot send the token; the signed token in the path stands in. The
  // first only redirects to the second.
  'GET /api/viewer-frame/:token/:name',
  'GET /api/viewer-frame/:token/:name/',
  'GET /api/viewer-frame/:token/:name/v/*',

  // The Even app has a bearer token of its own, checked in the route. The GETs
  // are its connection check, and answer without one too.
  'POST /api/even-agent',
  'POST /api/even-agent/v1',
  'POST /api/even-agent/chat/completions',
  'POST /api/even-agent/v1/chat/completions',
  'GET /api/even-agent',
  'GET /api/even-agent/v1',
  'GET /api/even-agent/models',
  'GET /api/even-agent/v1/models',
]);

/** Must be registered before every `/api` route: one registered earlier is not covered. */
export const apiAuthMiddleware = createMiddleware(async (c, next) => {
  // Only the route about to run counts. A request can match several, and an
  // exempt one further on must not open the one that answers.
  const route = matchedRoutes(c)[c.req.routeIndex + 1];
  if (route && ROUTES_WITHOUT_PASSWORD.has(`${route.method} ${route.path}`)) return next();
  // A media ticket is good for the raw file URLs and nothing else, so taking
  // one here opens no other route.
  return fileAuthMiddleware(c, next);
});
