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

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { IDENTITY } from '../../../shared/identity';
import { atomicWriteFile } from '../utils/storage';
import { loadMainSettings, mainAvailable, resolveMainFolder } from './main-settings';
import {
  currentTemplate,
  loadTemplate,
  type RenderedFile,
  refreshTemplate,
  renderTemplate,
  sampleSpaceOf,
} from './main-template/template';

/**
 * The sample spaces already put in this folder. A sample is written once and
 * is the person's from then on: deleted, it stays deleted, and a newer sample
 * of the same name does not overwrite what they made of it.
 */
export const SAMPLES_FILE = `.${IDENTITY.binaryName}/samples.json`;

let serverUrl: string | null = null;

/** Where this server is reached, for the files that tell the main how to check a space. */
export function setMainServerUrl(url: string): void {
  serverUrl = url;
}

function rendered() {
  return renderTemplate(currentTemplate(), { server: serverUrl ?? 'https://<this server>' });
}

/** What the main is asked on its first start, or null when the template asks nothing. */
export function mainGreeting(): string | null {
  return rendered().greeting;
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
  const { managed, initial, samples } = rendered();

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

  written.push(...(await placeSamples(folder, samples)));
  return written;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function placeSamples(folder: string, samples: RenderedFile[]): Promise<string[]> {
  const ledgerPath = join(folder, SAMPLES_FILE);
  let placed: string[] = [];
  try {
    const parsed = JSON.parse((await readOrNull(ledgerPath)) ?? '{}') as { placed?: unknown };
    if (Array.isArray(parsed.placed)) placed = parsed.placed.filter((n): n is string => typeof n === 'string');
  } catch {
    // Unreadable is treated as empty: at worst a sample is offered again.
  }
  const bySpace = new Map<string, RenderedFile[]>();
  for (const file of samples) {
    const name = sampleSpaceOf(file.path);
    if (placed.includes(name)) continue;
    bySpace.set(name, [...(bySpace.get(name) ?? []), file]);
  }
  if (bySpace.size === 0) return [];
  const written: string[] = [];
  for (const [name, files] of bySpace) {
    // A space of that name made by the person or the main is theirs.
    if (!(await exists(join(folder, 'spaces', name)))) {
      for (const file of files) {
        const target = join(folder, file.path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, file.content, { flag: 'wx' });
        written.push(file.path);
      }
    }
    placed.push(name);
  }
  await mkdir(dirname(ledgerPath), { recursive: true });
  await atomicWriteFile(ledgerPath, `${JSON.stringify({ placed }, null, 2)}\n`);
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
