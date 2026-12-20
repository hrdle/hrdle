import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { ViewerSummary } from '../../../../shared/types';
import { VIEWER_NAME } from './viewer-frame';

export const VIEWER_MANIFEST = 'viewer.json';
export const VIEWER_PAGE = 'index.html';

function strings(value: unknown, pattern: RegExp): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim().toLowerCase().replace(/^\./, ''))
    .filter((v) => pattern.test(v));
}

/**
 * One viewer from its manifest, or null when it says it opens nothing: a
 * viewer is offered by file type, so one without a type has no place in any
 * menu.
 */
export function parseViewerManifest(name: string, raw: string): ViewerSummary | null {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!manifest || typeof manifest !== 'object') return null;
  const extensions = strings(manifest.extensions, /^[a-z0-9][a-z0-9._+-]{0,31}$/);
  const mimeTypes = strings(manifest.mimeTypes, /^[a-z0-9.+-]+\/([a-z0-9.+-]+|\*)$/);
  if (extensions.length === 0 && mimeTypes.length === 0) return null;
  const title = typeof manifest.title === 'string' ? manifest.title.trim() : '';
  const description = typeof manifest.description === 'string' ? manifest.description.trim() : '';
  return { name, title: title || name, description: description || undefined, extensions, mimeTypes };
}

/** The viewers in the main's folder, by title. A folder counts once it has both its page and its manifest. */
export async function listViewers(folder: string): Promise<ViewerSummary[]> {
  const root = join(folder, 'viewers');
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return [];
  }
  const found = await Promise.all(
    names
      .filter((n) => VIEWER_NAME.test(n))
      .map(async (name) => {
        const dir = join(root, name);
        const page = await stat(join(dir, VIEWER_PAGE)).catch(() => null);
        if (!page?.isFile()) return null;
        const raw = await readFile(join(dir, VIEWER_MANIFEST), 'utf-8').catch(() => null);
        return raw === null ? null : parseViewerManifest(name, raw);
      }),
  );
  return found
    .filter((v): v is ViewerSummary => v !== null)
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** The viewer's folder, when it is a viewer. */
export async function viewerDir(folder: string, name: string): Promise<string | null> {
  if (!VIEWER_NAME.test(name)) return null;
  const dir = join(folder, 'viewers', name);
  const page = await stat(join(dir, VIEWER_PAGE)).catch(() => null);
  return page?.isFile() ? dir : null;
}

/**
 * A file inside the viewer's folder, by realpath, so a symlink out of it
 * serves nothing. Dotfiles are not served: they are an editor's or a tool's,
 * not the page's.
 */
export async function viewerFile(dir: string, rel: string): Promise<string | null> {
  const parts = rel.split('/');
  if (parts.some((p) => p === '' || p.startsWith('.') || p.includes('\\'))) return null;
  try {
    const root = await realpath(dir);
    const full = await realpath(join(dir, ...parts));
    const inside = relative(root, full);
    if (!inside || inside.startsWith(`..${sep}`) || inside === '..') return null;
    return (await stat(full)).isFile() ? full : null;
  } catch {
    return null;
  }
}
