/**
 * What hrdle puts in the main's folder, from the template repository
 * (`main-template/template.ts`).
 *
 * The template's `initial` files (`CLAUDE.md`) belong to the person and the
 * main: written once, when missing, and never again. Its `managed` files, all
 * under `.claude/`, are hrdle's and are rewritten whenever they differ, so a
 * new template tag changes how the main behaves on every machine.
 *
 * The skill is the way in for "make me a screen for ...": a rule with `paths`
 * is read only once a file under those paths is touched, so a rule scoped to
 * `spaces/**` cannot answer the first request, which touches nothing yet. Both
 * carry the same contract, because either may be the only one read.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { atomicWriteFile } from '../utils/storage';
import { loadMainSettings, mainAvailable, resolveMainFolder } from './main-settings';
import { currentTemplate, loadTemplate, refreshTemplate, type RenderedFile, renderTemplate } from './main-template/template';

let serverUrl: string | null = null;

/** Where this server is reached, for the files that tell the main how to check a space. */
export function setMainServerUrl(url: string): void {
  serverUrl = url;
}

function rendered() {
  return renderTemplate(currentTemplate(), { server: serverUrl ?? 'https://<this server>' });
}

/** hrdle's files in the main's folder, by path relative to it. */
export function managedFiles(): RenderedFile[] {
  return rendered().managed;
}

async function readOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf-8');
  } catch {
    return null;
  }
}

/** Create the folder and bring hrdle's files up to date. Returns the paths written. */
export async function prepareMainFolder(folder: string): Promise<string[]> {
  await mkdir(join(folder, 'spaces'), { recursive: true });
  const written: string[] = [];
  const { managed, initial } = rendered();

  for (const file of initial) {
    try {
      // `wx`: a file that appeared since the check is theirs, not ours.
      await writeFile(join(folder, file.path), file.content, { flag: 'wx' });
      written.push(file.path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }

  for (const file of managed) {
    const target = join(folder, file.path);
    if ((await readOrNull(target)) === file.content) continue;
    await mkdir(dirname(target), { recursive: true });
    await atomicWriteFile(target, file.content);
    written.push(file.path);
  }
  return written;
}

const REFRESH_MS = 24 * 60 * 60 * 1000;

/**
 * Look for a newer template now and once a day, and rewrite the main's files
 * when one arrives. A failed look costs nothing: the template in use stays.
 */
export function startTemplateUpdates(): void {
  if (!mainAvailable()) return;
  const look = async () => {
    try {
      if (!(await refreshTemplate())) return;
      console.log(`[template] now ${currentTemplate().manifest.version}`);
      const settings = await loadMainSettings();
      const folder = settings.enabled ? resolveMainFolder(settings.folder) : null;
      if (folder) await prepareMainFolder(folder);
    } catch (err) {
      console.warn('[template] could not look for a newer template:', err instanceof Error ? err.message : err);
    }
  };
  void look();
  setInterval(look, REFRESH_MS);
}

export { loadTemplate };
