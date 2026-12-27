/**
 * The companion app's credential.
 *
 * Its own token rather than a login's: a login's expires after seven days,
 * which an app left running outlives, and it opens every session. This one
 * opens `/ws/lan`, with the audio under it, and nothing else. Only its hash is kept, so reading this file
 * does not give the token away, and deleting the file revokes it.
 */

import { createHash, randomBytes } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteFile, ensureDataDir, getDataDir } from '../utils/storage';
import { timingSafeStringEqual } from '../utils/timing-safe-equal';

const FILE = 'lan-relay.json';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** A new token. The phone paired before stops being let in. */
export async function issueLanToken(): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const path = join(await ensureDataDir(), FILE);
  await atomicWriteFile(path, `${JSON.stringify({ tokenHash: hash(token), pairedAt: Date.now() }, null, 2)}\n`, 0o600);
  return token;
}

export async function revokeLanToken(): Promise<void> {
  await unlink(join(getDataDir(), FILE)).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
  });
}

async function storedHash(): Promise<string | null> {
  try {
    const stored = JSON.parse(await readFile(join(getDataDir(), FILE), 'utf-8')) as { tokenHash?: unknown };
    return typeof stored.tokenHash === 'string' && stored.tokenHash.length === 64 ? stored.tokenHash : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[lan] cannot read ${FILE}`);
    return null;
  }
}

export async function lanPaired(): Promise<boolean> {
  return (await storedHash()) !== null;
}

export async function lanTokenValid(authorization: string | null | undefined): Promise<boolean> {
  const given = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
  const stored = await storedHash();
  return !!given && !!stored && timingSafeStringEqual(hash(given), stored);
}
