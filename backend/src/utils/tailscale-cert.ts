import { X509Certificate, createPrivateKey } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const RENEW_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;

export interface CertPaths {
  certPath: string;
  keyPath: string;
}

interface IssuedPair {
  cert: string;
  key: string;
}

export type CertResult =
  | { status: 'current' | 'renewed' }
  /** Not renewed, but the one on disk still holds until `expires`. */
  | { status: 'kept'; error: string; expires: Date }
  | { status: 'failed'; error: string };

/**
 * Taken from stdout rather than written by `tailscale` itself: the macOS app's
 * CLI is sandboxed and may not write to a path it is given.
 */
export function requestCertificate(host: string): IssuedPair {
  // The first one can take a while to be issued.
  console.log('Requesting the Tailscale certificate...');
  const result = Bun.spawnSync(['tailscale', 'cert', '--cert-file', '-', '--key-file', '-', host]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString().trim() || `tailscale cert exited with ${result.exitCode}`);
  return splitPem(result.stdout.toString());
}

/** The certificate chain and the key out of one stream, whatever their order. */
export function splitPem(text: string): IssuedPair {
  const blocks = text.match(/-----BEGIN ([A-Z0-9 ]+)-----[\s\S]*?-----END \1-----/g) ?? [];
  const isKey = (block: string) => /^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(block);
  const key = blocks.filter(isKey);
  const chain = blocks.filter((block) => block.startsWith('-----BEGIN CERTIFICATE-----'));
  // Never the output itself in the message: it may hold the key.
  if (key.length !== 1 || chain.length === 0) throw new Error('tailscale cert did not return a certificate and a key');
  return { cert: `${chain.join('\n')}\n`, key: `${key[0]}\n` };
}

/** When the pair stops being usable, or undefined where it is not a pair. */
function expiryOf({ cert, key }: IssuedPair): Date | undefined {
  try {
    const parsed = new X509Certificate(cert);
    if (!parsed.checkPrivateKey(createPrivateKey(key))) return undefined;
    const expires = new Date(parsed.validTo);
    return Number.isNaN(expires.getTime()) ? undefined : expires;
  } catch {
    return undefined;
  }
}

function readPair({ certPath, keyPath }: CertPaths): IssuedPair | undefined {
  try {
    return { cert: readFileSync(certPath, 'utf8'), key: readFileSync(keyPath, 'utf8') };
  } catch {
    return undefined;
  }
}

function writePair({ certPath, keyPath }: CertPaths, { cert, key }: IssuedPair): void {
  mkdirSync(dirname(certPath), { recursive: true, mode: 0o700 });
  const files = [
    { path: keyPath, text: key, mode: 0o600 },
    { path: certPath, text: cert, mode: 0o644 },
  ].map((file) => ({ ...file, temp: `${file.path}.${process.pid}.tmp` }));
  try {
    for (const { temp, text, mode } of files) {
      writeFileSync(temp, text, { mode });
      chmodSync(temp, mode);
    }
    for (const { temp, path } of files) renameSync(temp, path);
  } finally {
    for (const { temp } of files) rmSync(temp, { force: true });
  }
}

/**
 * Leaves a usable certificate at `paths`, renewing one that ends within a week.
 * A renewal that fails does not take away one that still holds.
 */
export function ensureCertificate(
  host: string,
  paths: CertPaths,
  { request = requestCertificate, now = Date.now() }: { request?: (host: string) => IssuedPair; now?: number } = {},
): CertResult {
  const present = readPair(paths);
  const expires = present && expiryOf(present);
  if (expires && expires.getTime() - now > RENEW_BEFORE_MS) return { status: 'current' };

  try {
    const issued = request(host);
    if (!expiryOf(issued)) throw new Error('tailscale cert returned a certificate and a key that do not match');
    writePair(paths, issued);
    return { status: 'renewed' };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (expires && expires.getTime() > now) return { status: 'kept', error, expires };
    return { status: 'failed', error };
  }
}
