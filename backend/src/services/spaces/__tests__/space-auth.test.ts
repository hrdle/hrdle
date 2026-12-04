import { describe, expect, test } from 'bun:test';
import {
  cookieValue,
  isOwnAddress,
  issueSession,
  issueTicket,
  redeemTicket,
  safeNext,
  SPACE_COOKIE,
  validSession,
} from '../space-auth';

const SECRET = 'test-secret';

describe('tickets', () => {
  test('are good once, within their minute, under the secret that signed them', () => {
    const now = 1_000_000;
    const ticket = issueTicket(SECRET, now);
    expect(redeemTicket(ticket, 'other', now)).toBe(false);
    expect(redeemTicket(ticket, SECRET, now + 61_000)).toBe(false);
    expect(redeemTicket(ticket, SECRET, now + 1_000)).toBe(true);
    expect(redeemTicket(ticket, SECRET, now + 2_000)).toBe(false);
  });

  test('a session token is not a ticket, and a ticket is not a session', () => {
    expect(redeemTicket(issueSession(SECRET), SECRET)).toBe(false);
    expect(validSession(issueTicket(SECRET), SECRET)).toBe(false);
  });

  test('a tampered token is refused', () => {
    const session = issueSession(SECRET);
    const [kind, exp, nonce, sig] = session.split('.');
    expect(validSession(`${kind}.${Number(exp) + 1}.${nonce}.${sig}`, SECRET)).toBe(false);
    expect(validSession(session, SECRET)).toBe(true);
  });
});

test('the cookie is read by its name', () => {
  expect(cookieValue(`a=1; ${SPACE_COOKIE}=x.y=z; b=2`)).toBe('x.y=z');
  expect(cookieValue('a=1')).toBeUndefined();
});

test('a ticket sends the browser to a space and nowhere else', () => {
  expect(safeNext('/spaces/water/')).toBe('/spaces/water/');
  expect(safeNext('https://evil.example/')).toBeNull();
  expect(safeNext('//evil.example/spaces/x/')).toBeNull();
  expect(safeNext('/spaces/water//evil.example')).toBeNull();
  expect(safeNext('/api/files/read')).toBeNull();
});

test('loopback is this machine, an address on the tailnet is not', () => {
  expect(isOwnAddress('127.0.0.1')).toBe(true);
  expect(isOwnAddress('::ffff:127.0.0.1')).toBe(true);
  expect(isOwnAddress('100.64.0.254')).toBe(false);
  expect(isOwnAddress(undefined)).toBe(false);
});
