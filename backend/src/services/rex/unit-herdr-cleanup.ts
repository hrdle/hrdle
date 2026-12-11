import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { basename, join } from 'node:path';
import { IDENTITY, SERVICE } from '../../../../shared/identity';
import { getDataDir, rewriteUserFile } from '../../utils/storage';

/**
 * Takes `herdr.service` out of the server's own systemd unit. The setup before
 * Rex wrote `Wants=herdr.service`, and `hrdle update` replaces the binary but
 * not the unit, so every restart of hrdle started herdr again - which resumed
 * every agent herdr had saved, a second process on each conversation already
 * running on Rex, and made the main wait for a migration that had finished.
 */

const HERDR_UNIT = 'herdr.service';
const DEPENDENCY = /^(After|Wants|Requires|BindsTo|Requisite)=(.*)$/;

export function stripHerdrFromUnit(content: string): { content: string; changed: boolean } {
  const lines = content.split('\n');
  const out: string[] = [];
  let changed = false;
  for (const line of lines) {
    const m = DEPENDENCY.exec(line);
    if (!m || !m[2].split(/\s+/).includes(HERDR_UNIT)) {
      out.push(line);
      continue;
    }
    changed = true;
    const rest = m[2].split(/\s+/).filter((u) => u && u !== HERDR_UNIT);
    if (rest.length > 0) {
      out.push(`${m[1]}=${rest.join(' ')}`);
      continue;
    }
    // The comment above a dependency that is gone explains only that dependency.
    while (out.length > 0 && out[out.length - 1].startsWith('#')) out.pop();
  }
  return { content: changed ? out.join('\n') : content, changed };
}

export async function removeHerdrFromUnit(
  opts: { home?: string; dataDir?: string; execPath?: string; reload?: () => void } = {},
): Promise<string | null> {
  if (platform() !== 'linux') return null;
  // Run from source, the unit belongs to an installed hrdle.
  if (!basename(opts.execPath ?? process.execPath).startsWith(IDENTITY.binaryName)) return null;
  const file = join(opts.home ?? homedir(), '.config', 'systemd', 'user', SERVICE.unitFile);
  let before: string;
  try {
    before = await readFile(file, 'utf8');
  } catch {
    return null;
  }
  const result = stripHerdrFromUnit(before);
  if (!result.changed) return null;
  const backupDir = join(opts.dataDir ?? getDataDir(), 'unit-backup');
  await mkdir(backupDir, { recursive: true });
  const backup = join(backupDir, SERVICE.unitFile);
  await copyFile(file, backup);
  await rewriteUserFile(file, result.content);
  (opts.reload ?? (() => Bun.spawnSync(['systemctl', '--user', 'daemon-reload'])))();
  console.log(`removed ${HERDR_UNIT} from ${file} (the file before: ${backup})`);
  return file;
}
