import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SpaceSummary } from '../../../../shared/types';
import { SPACE_NAME } from './space-host';

/** The space's picture, written by the main. A PNG, whatever a browser saved. */
export const SPACE_SCREENSHOT = 'screenshot.png';

async function readMeta(dir: string): Promise<{ title?: string; description?: string }> {
  try {
    const meta = JSON.parse(await readFile(join(dir, 'space.json'), 'utf-8'));
    return {
      title: typeof meta.title === 'string' ? meta.title : undefined,
      description: typeof meta.description === 'string' ? meta.description : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * The spaces in the main's folder, most recently changed first. A folder counts
 * once it has an `app.ts`; one being written that has not reached it yet is not
 * a space anyone can open.
 */
export async function listSpaces(folder: string): Promise<SpaceSummary[]> {
  const root = join(folder, 'spaces');
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return [];
  }
  const found = await Promise.all(
    names
      .filter((n) => SPACE_NAME.test(n))
      .map(async (name): Promise<SpaceSummary | null> => {
        const dir = join(root, name);
        const app = await stat(join(dir, 'app.ts')).catch(() => null);
        if (!app) return null;
        const files = await readdir(dir);
        const times = await Promise.all(
          files
            .filter((f) => !f.startsWith('data.db'))
            .map((f) => stat(join(dir, f)).then((s) => s.mtimeMs).catch(() => 0)),
        );
        const meta = await readMeta(dir);
        const shot = await stat(join(dir, SPACE_SCREENSHOT)).catch(() => null);
        return {
          name,
          title: meta.title?.trim() || name,
          description: meta.description?.trim() || undefined,
          updatedAt: new Date(Math.max(app.mtimeMs, ...times)).toISOString(),
          screenshotAt: shot?.isFile() ? shot.mtime.toISOString() : undefined,
        };
      }),
  );
  return found
    .filter((s): s is SpaceSummary => s !== null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
