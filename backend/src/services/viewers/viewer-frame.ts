/**
 * How a viewer page is put in front of a file.
 *
 * What this guards against: accidents. A viewer is code the main wrote,
 * trusted as a space is - the main already reads every file with its own
 * shell, and a space reaches the network freely, so a frame cannot keep a
 * hostile main from anything. What it does stop is a file leaving by
 * mistake: an image URL inside the file a renderer follows, a library that
 * loads from a CDN or reports home, a viewer that fetches something it
 * should not. It does not stop a viewer written to leak, and nothing here
 * should be read as if it did. If viewers ever come from anywhere but the
 * main (a store, another person, a package), this premise has to be
 * revisited before they are offered.
 *
 * - The app frames a wrapper page, and the wrapper frames the viewer. Both
 *   carry `sandbox allow-scripts` in their CSP header, so they have an opaque
 *   origin even when opened on their own: neither can read the app's storage
 *   or token.
 * - The viewer's CSP allows no connection of any kind, and loads only from
 *   its own folder, `blob:` and `data:`.
 * - A sandboxed frame may still navigate itself, and the URL it navigates to
 *   is a request carrying whatever it put in it. Its own CSP has no say over
 *   that; the frame-src of the document around it does, which is the reason
 *   for the wrapper.
 *
 * Measured in Chromium and not stopped by any of this: WebRTC (CSP has no
 * directive Chromium enforces over it), `<link rel=prerender>`
 * (NoStatePrefetch ignores `default-src`), and `postMessage` to the other
 * frames on the page (a space, a chat card), which may reach the network.
 *
 * The prerendered URL can carry the file's text, is requested as soon as the
 * link is in the page, however it got there, and may be followed by requests
 * from the page it answers with (its icon). No header or kind of frame tried
 * stopped it: `prefetch-src`, Permissions-Policy, Connection-Allowlist,
 * COOP/COEP, `credentialless`, or a `srcdoc`, `blob:` or `data:` frame.
 * Firefox does not prerender; Safari was not measured.
 *
 * Inline script runs, so a viewer that puts a file in with `innerHTML` runs
 * the script in it (`onerror`), which can send out that way:
 * - the file it is in;
 * - what the viewer kept of the files drawn before it in the same frame;
 * - every file drawn after it in the same frame.
 * The app keeps one frame while the same viewer goes from file to file
 * without the list in between (a file link pressed with a file open, or the
 * list beside the file on a phone on its side). The script cannot read the
 * app, the wrapper or `localStorage`.
 *
 * A file that may hold a secret is therefore never handed to a viewer
 * unless the person picks one for that file.
 *
 * Nothing here imports the server, so the browser tests serve these exact
 * headers and documents.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

/** A viewer's folder name: what its URL carries, so it is kept to a safe set. */
export const VIEWER_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Where viewer pages are served on the app's port, outside the password middleware. */
export const VIEWER_FRAME_PREFIX = '/api/viewer-frame';

const TOKEN_MS = 12 * 60 * 60 * 1000;

/**
 * The frame URL's credential. An iframe sends no Authorization header, and a
 * cookie does not ride on a sandboxed frame's subresource requests, so the
 * URL itself carries a signed grant for one viewer. It also carries the
 * app's origin, which the CSP must name and which a proxy in front of the
 * server (Vite's, in development) rewrites out of the Host header.
 */
export function issueViewerToken(name: string, origin: string, secret: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ n: name, o: origin, e: now + TOKEN_MS })).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
}

/** The app origin the token was issued for, when it is valid for that viewer. */
export function checkViewerToken(token: string, name: string, secret: string, now = Date.now()): string | null {
  const [payload, mac, extra] = token.split('.');
  if (!payload || !mac || extra !== undefined) return null;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const grant = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8'));
    if (grant.n !== name || !(grant.e > now) || !isOrigin(grant.o)) return null;
    return grant.o;
  } catch {
    return null;
  }
}

function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(`viewer.${payload}`).digest('base64url');
}

/** `https://host:port`, and nothing a CSP source list could be split on. */
export function isOrigin(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\/([a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(:\d{1,5})?$/.test(value);
}

/** The wrapper's path, relative to the server. */
export function viewerFramePath(token: string, name: string): string {
  return `${VIEWER_FRAME_PREFIX}/${token}/${name}/`;
}

/** Absolute, since a CSP source is: the folder the viewer's own files are served from. */
function viewerBase(origin: string, token: string, name: string): string {
  return `${origin}${viewerFramePath(token, name)}v/`;
}

export function wrapperCsp(origin: string, token: string, name: string): string {
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `frame-src ${viewerBase(origin, token, name)}index.html`,
    `frame-ancestors ${origin}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

export function viewerCsp(origin: string, token: string, name: string): string {
  const own = viewerBase(origin, token, name);
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src ${own} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:`,
    `style-src ${own} 'unsafe-inline' blob: data:`,
    `img-src ${own} blob: data:`,
    `font-src ${own} blob: data:`,
    `media-src ${own} blob: data:`,
    'worker-src blob:',
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "manifest-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

/** Headers every response under a viewer's frame URL carries. */
export function viewerHeaders(csp: string): Record<string, string> {
  return {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    // The URL holds the token.
    'Referrer-Policy': 'no-referrer',
    'X-DNS-Prefetch-Control': 'off',
    'Cache-Control': 'no-store',
    // A module script is fetched with CORS, and the frame's origin is opaque.
    'Access-Control-Allow-Origin': '*',
  };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function wrapperDocument(title: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>html,body{margin:0;height:100%;background:transparent}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><iframe sandbox="allow-scripts" src="v/index.html" title="${escapeHtml(title)}"></iframe></body></html>`;
}


/**
 * What a viewer's folder may serve: a page and what a page loads. Anything
 * else (a `.ts` file, a database) is not served, because a viewer has no
 * server side and nothing else in its folder is meant for the browser.
 */
const STATIC_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
};

export function staticType(file: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase();
  return (ext && STATIC_TYPES[ext]) || null;
}
