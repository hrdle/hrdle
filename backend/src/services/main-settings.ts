/**
 * The "main" setting: one folder whose workspace sits at the top of the list
 * and is the conversation a person always comes back to.
 *
 * A server setting, so every device reads the same answer. The main is the
 * folder, not a workspace id: herdr hands a closed workspace's id to the next
 * one after a restart, and the workspace itself is something hrdle recreates
 * whenever it is missing (`main-workspace.ts`).
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize, relative } from 'node:path';
import { envVar } from '../../../shared/identity';
import { atomicWriteFile, createMutationLock, ensureDataDir, getDataDir } from '../utils/storage';
import { getAgentAvailability } from './agent-availability';
import { expandHome } from '../utils/shell';

export interface MainSettings {
  enabled: boolean;
  /** As the person typed it (`~/main`); expanded only where it is used. */
  folder: string;
  /**
   * When it was last switched on. A device opens the main on its first load
   * after this changes, and keeps its own last-opened view otherwise.
   */
  enabledAt?: string;
  /** The workspace last found for the folder. A hint, checked against the folder every time. */
  workspaceId?: string;
}

export const DEFAULT_MAIN_FOLDER = '~/main';

/**
 * `0` hides the main altogether: no switch, and everything behaves as if the
 * setting were off. For a server whose owner wants none of it on any device.
 */
export const MAIN_ENV = envVar('MAIN');

export function mainAvailable(): boolean {
  return process.env[MAIN_ENV] !== '0';
}

const FILE_NAME = 'main.json';
const withLock = createMutationLock();

function settingsPath(): string {
  return join(getDataDir(), FILE_NAME);
}

// Read on every list build, so kept in memory; this module is the only writer.
let cache: MainSettings | null = null;

export async function loadMainSettings(): Promise<MainSettings> {
  if (cache) return cache;
  cache = await readMainSettings();
  return cache;
}

async function readMainSettings(): Promise<MainSettings> {
  try {
    const parsed = JSON.parse(await readFile(settingsPath(), 'utf-8')) as Partial<MainSettings>;
    return {
      enabled: parsed.enabled === true,
      folder: typeof parsed.folder === 'string' && parsed.folder ? parsed.folder : DEFAULT_MAIN_FOLDER,
      enabledAt: typeof parsed.enabledAt === 'string' ? parsed.enabledAt : undefined,
      workspaceId: typeof parsed.workspaceId === 'string' ? parsed.workspaceId : undefined,
    };
  } catch (err) {
    // Never set: on by default, the settings screen being where it is turned
    // off. Not on a machine without Claude Code, though, where the main would
    // be a workspace holding a shell and a failed start.
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    return { enabled: missing && (await claudeInstalled()), folder: DEFAULT_MAIN_FOLDER };
  }
}

async function claudeInstalled(): Promise<boolean> {
  const { agents } = await getAgentAvailability();
  return agents.claude?.installed === true;
}

/** For tests that point the data directory somewhere else. */
export function resetMainSettingsCache(): void {
  cache = null;
}

export async function updateMainSettings(
  update: (current: MainSettings) => MainSettings,
): Promise<MainSettings> {
  return withLock(async () => {
    const next = update(await loadMainSettings());
    await ensureDataDir();
    await atomicWriteFile(settingsPath(), `${JSON.stringify(next, null, 2)}\n`);
    cache = next;
    return next;
  });
}

/**
 * The folder as an absolute path, or null when it may not be one.
 *
 * It has to lie strictly inside the home directory. hrdle writes
 * `.claude/rules` and `.claude/skills` into it, and in the home directory
 * itself those are the user-level ones: every Claude Code session on the
 * machine would start reading the main's role as its own.
 */
export function resolveMainFolder(folder: string, home: string = homedir()): string | null {
  const expanded = expandHome(folder.trim());
  if (!isAbsolute(expanded)) return null;
  const abs = normalize(expanded).replace(/\/+$/, '');
  const rel = relative(home, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  if (rel === '.claude' || rel.startsWith('.claude/')) return null;
  return abs;
}

/** The main's folder while the main is switched on, else null. */
export async function enabledMainFolder(): Promise<string | null> {
  if (!mainAvailable()) return null;
  const settings = await loadMainSettings();
  return settings.enabled ? resolveMainFolder(settings.folder) : null;
}
