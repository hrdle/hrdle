import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureCertificate, splitPem } from '../tailscale-cert';

const DAY = 24 * 60 * 60 * 1000;
const HOST = 'box.example.ts.net';

let dir: string;
let paths: { certPath: string; keyPath: string };
let old: { cert: string; key: string };
let fresh: { cert: string; key: string };

/** A pair that ends 90 days from now. */
function makePair(): { cert: string; key: string } {
  const at = mkdtempSync(join(tmpdir(), 'cert-'));
  try {
    const [cert, key] = [join(at, 'c'), join(at, 'k')];
    const made = Bun.spawnSync([
      'openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-days', '90', '-subj', `/CN=${HOST}`, '-keyout', key, '-out', cert,
    ]);
    if (made.exitCode !== 0) throw new Error(made.stderr.toString());
    return { cert: readFileSync(cert, 'utf8'), key: readFileSync(key, 'utf8') };
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

const inDays = (days: number) => Date.now() + days * DAY;
const refused = () => {
  throw new Error('operation not permitted');
};
const unasked = () => {
  throw new Error('asked for a certificate it did not need');
};
const place = (pair: { cert: string; key: string }) => {
  writeFileSync(paths.certPath, pair.cert);
  writeFileSync(paths.keyPath, pair.key);
};
const placed = () => ({ cert: readFileSync(paths.certPath, 'utf8'), key: readFileSync(paths.keyPath, 'utf8') });

beforeAll(() => {
  old = makePair();
  fresh = makePair();
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'certs-'));
  paths = { certPath: join(dir, `${HOST}.crt`), keyPath: join(dir, `${HOST}.key`) };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('ensureCertificate', () => {
  test('leaves one with more than a week to go', () => {
    place(old);
    expect(ensureCertificate(HOST, paths, { request: unasked, now: inDays(80) })).toEqual({ status: 'current' });
  });

  test('renews one in its last week, the key readable by its owner alone', () => {
    place(old);
    expect(ensureCertificate(HOST, paths, { request: () => fresh, now: inDays(85) })).toEqual({ status: 'renewed' });
    expect(placed()).toEqual(fresh);
    expect(statSync(paths.keyPath).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).sort()).toEqual([`${HOST}.crt`, `${HOST}.key`]);
  });

  test('makes the folder and the pair where there is none', () => {
    paths = { certPath: join(dir, 'new', 'a.crt'), keyPath: join(dir, 'new', 'a.key') };
    expect(ensureCertificate(HOST, paths, { request: () => fresh })).toEqual({ status: 'renewed' });
    expect(placed()).toEqual(fresh);
  });

  test('goes on with one that still holds when it cannot be renewed', () => {
    place(old);
    const result = ensureCertificate(HOST, paths, { request: refused, now: inDays(85) });
    expect(result).toMatchObject({ status: 'kept', error: 'operation not permitted' });
    expect(placed()).toEqual(old);
  });

  test('fails when the one it cannot renew has ended, or there is none', () => {
    expect(ensureCertificate(HOST, paths, { request: refused })).toMatchObject({ status: 'failed' });
    place(old);
    expect(ensureCertificate(HOST, paths, { request: refused, now: inDays(91) })).toEqual({
      status: 'failed',
      error: 'operation not permitted',
    });
  });

  test('does not take a certificate for another key', () => {
    place(old);
    const mixed = { cert: fresh.cert, key: old.key };
    expect(ensureCertificate(HOST, paths, { request: () => mixed, now: inDays(85) }).status).toBe('kept');
    expect(placed()).toEqual(old);
    place(mixed);
    expect(ensureCertificate(HOST, paths, { request: () => fresh }).status).toBe('renewed');
  });
});

describe('splitPem', () => {
  test('keeps the whole chain, whichever comes first', () => {
    for (const text of [old.cert + fresh.cert + old.key, old.key + old.cert + fresh.cert]) {
      expect(splitPem(text)).toEqual({ cert: old.cert + fresh.cert, key: old.key });
    }
  });

  test('does not repeat the key in its error', () => {
    expect(() => splitPem(old.key)).toThrow('did not return a certificate and a key');
  });
});
