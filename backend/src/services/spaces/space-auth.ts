/**
 * Who may reach a space, on a server that asks for a password.
 *
 * Spaces are served from a port of their own (`SPACE_PORT_OFFSET` above the
 * app's), which makes them a different origin: they cannot read the app's
 * storage or token, and inside that origin a space's own `fetch` is
 * same-origin, so a cookie rides on it. That is the whole reason for the port.
 * Framed by the app at the app's own origin under an opaque sandbox, a page
 * load carried the cookie but the space's `fetch` calls never did, whatever
 * the cookie's SameSite, so a login could not be put in front of them.
 *
 * The app, already logged in, asks for a ticket that lives a minute and is
 * good once; the space port trades it for a cookie. Only the ticket is ever in
 * a URL, so a copied link opens nothing.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { IDENTITY } from '../../../../shared/identity';
import { getJwtSecret } from '../../middleware/auth';

/** `+1` is the discovery listener's. */
export const SPACE_PORT_OFFSET = 2;

export const SPACE_COOKIE = `${IDENTITY.binaryName}_space`;
const TICKET_MS = 60_000;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

let spaceOrigin: string | null = null;

/** Where spaces are served, for the URLs the app is handed. */
export function setSpaceOrigin(origin: string): void {
  spaceOrigin = origin;
}

export function getSpaceOrigin(): string | null {
  return spaceOrigin;
}

function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function issue(kind: 'ticket' | 'session', ttl: number, secret: string, now: number): string {
  const payload = `${kind}.${now + ttl}.${randomBytes(9).toString('base64url')}`;
  return `${payload}.${sign(payload, secret)}`;
}

/** The nonce of a valid, unexpired token of that kind, or null. */
function check(token: string, kind: 'ticket' | 'session', secret: string, now: number): string | null {
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== kind) return null;
  const payload = parts.slice(0, 3).join('.');
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(parts[3]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (!(Number(parts[1]) > now)) return null;
  return parts[2];
}

const usedTickets = new Map<string, number>();

export function issueTicket(secret = getJwtSecret(), now = Date.now()): string {
  return issue('ticket', TICKET_MS, secret, now);
}

/** True once per ticket, within its minute. */
export function redeemTicket(ticket: string, secret = getJwtSecret(), now = Date.now()): boolean {
  const nonce = check(ticket, 'ticket', secret, now);
  if (!nonce || usedTickets.has(nonce)) return false;
  for (const [n, at] of usedTickets) if (at + TICKET_MS < now) usedTickets.delete(n);
  usedTickets.set(nonce, now);
  return true;
}

export function issueSession(secret = getJwtSecret(), now = Date.now()): string {
  return issue('session', SESSION_MS, secret, now);
}

export function validSession(value: string | undefined, secret = getJwtSecret(), now = Date.now()): boolean {
  return !!value && check(value, 'session', secret, now) !== null;
}

export function sessionCookie(value: string): string {
  // Lax, not None: the app and its spaces are one site (only the port differs),
  // so the frame is first-party, and a page on another site cannot post into a
  // space with the cookie attached.
  return `${SPACE_COOKIE}=${value}; Path=/; Max-Age=${SESSION_MS / 1000}; HttpOnly; Secure; SameSite=Lax`;
}

/** Takes the cookie back. Good from any port of this host, since a cookie does not know its port. */
export function expiredSessionCookie(): string {
  return `${SPACE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

export function cookieValue(header: string | null, name = SPACE_COOKIE): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

/**
 * A request from this machine itself: the main checking a space it has just
 * written with `curl`. It reaches the server by its tailnet name, so it
 * arrives from one of this machine's own addresses rather than from loopback.
 */
export function isOwnAddress(address: string | undefined): boolean {
  if (!address) return false;
  const ip = address.replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1') return true;
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) if (entry.address === ip) return true;
  }
  return false;
}

/** Where a ticket may send the browser: a space's page and nowhere else. */
export function safeNext(next: string | undefined): string | null {
  return next && /^\/spaces\/[a-z0-9][a-z0-9_-]{0,63}\//.test(next) && !next.includes('//', 1) ? next : null;
}
