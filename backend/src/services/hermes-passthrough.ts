import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteFile, ensureDataDir, getDataDir, rewriteUserFile } from '../utils/storage';
import { agentCommandPath } from './agent-availability';
import { hermesHome } from './hermes';

/**
 * Hermes's `terminal.client_env_passthrough`, which decides what a client
 * sends the gateway with `session.create`. hrdle once put the herdr pane
 * variables there; on Rex, Hermes reports its own session, so only taking
 * them out again is still needed.
 *
 * The list is written through `hermes config set` and never by editing the
 * YAML, which Hermes owns (it keeps the file's comments). What hrdle added is
 * kept in a ledger so uninstall takes out those names and nothing a person put
 * there themselves.
 */

export const PANE_ENV_NAMES = ['HERDR_PANE_ID', 'HERDR_TAB_ID', 'HERDR_WORKSPACE_ID'];
const KEY = 'terminal.client_env_passthrough';
const LEDGER_FILE = 'hermes-pane-env.json';
const STATUS_CACHE_MS = 60_000;

interface Ledger {
  profiles: Record<string, { added: string[]; at: string }>;
}

export interface HermesProfile {
  /** `default` for the home itself, which `hermes -p default` also names. */
  name: string;
  configPath: string;
}

export function mergePassthrough(current: string[], wanted: string[]): { next: string[]; added: string[] } {
  const added = wanted.filter((name) => !current.includes(name));
  return { next: [...current, ...added], added };
}

export function rollbackPassthrough(current: string[], added: string[]): string[] {
  return current.filter((name) => !added.includes(name));
}

export function hermesProfiles(home = hermesHome()): HermesProfile[] {
  const profiles: HermesProfile[] = [];
  const own = join(home, 'config.yaml');
  if (existsSync(own)) profiles.push({ name: 'default', configPath: own });
  try {
    for (const name of readdirSync(join(home, 'profiles'))) {
      const configPath = join(home, 'profiles', name, 'config.yaml');
      if (existsSync(configPath)) profiles.push({ name, configPath });
    }
  } catch {
    // no profiles
  }
  return profiles;
}

/** The list as the file holds it; undefined when it cannot be read as one. */
export function readPassthrough(yaml: string): string[] | undefined {
  try {
    const config = Bun.YAML.parse(yaml) as { terminal?: { client_env_passthrough?: unknown } } | null;
    const list = config?.terminal?.client_env_passthrough;
    if (list === null || list === undefined) return [];
    return Array.isArray(list) && list.every((v) => typeof v === 'string') ? list : undefined;
  } catch {
    return undefined;
  }
}

let statusCache: { at: number; value: boolean } | null = null;

/**
 * Whether every profile sends the pane variables. A machine with no Hermes
 * configuration counts as configured: there is nothing to tell anyone.
 */
export function hermesPaneEnvConfigured(given?: HermesProfile[]): boolean {
  if (!given && statusCache && Date.now() - statusCache.at < STATUS_CACHE_MS) return statusCache.value;
  const profiles = given ?? hermesProfiles();
  const value = profiles.every((profile) => {
    try {
      const list = readPassthrough(readFileSync(profile.configPath, 'utf8'));
      return !!list && PANE_ENV_NAMES.every((name) => list.includes(name));
    } catch {
      return false;
    }
  });
  if (!given) statusCache = { at: Date.now(), value };
  return value;
}

async function runHermes(bin: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const proc = Bun.spawn([bin, ...args], { env: process.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [out, err, exit] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { ok: exit === 0, out, err };
}

async function getList(bin: string, profile: string): Promise<string[]> {
  const res = await runHermes(bin, ['-p', profile, 'config', 'get', KEY, '--json']);
  if (!res.ok) throw new Error((res.err.trim() || res.out.trim()).split('\n')[0] || 'config get failed');
  const value = JSON.parse(res.out.trim() || 'null');
  if (value === null) return [];
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new Error(`${KEY} is not a list of names`);
  }
  return value;
}

/**
 * Writes the list through Hermes, then reads the file back to confirm it. On
 * Hermes 0.23 `config set` turns a non-empty list into `[]` by writing a file
 * that no longer parses (and merges the next key into one line), after which
 * Hermes runs on its defaults. So an empty list is written with `config unset`,
 * which leaves the default, and any write whose result does not read back as
 * the list asked for is undone byte for byte.
 */
async function setList(bin: string, profile: HermesProfile, list: string[]): Promise<void> {
  const before = readFileSync(profile.configPath, 'utf8');
  const args = list.length === 0
    ? ['-p', profile.name, 'config', 'unset', KEY]
    : ['-p', profile.name, 'config', 'set', KEY, JSON.stringify(list)];
  const res = await runHermes(bin, args);
  const after = readPassthrough(readFileSync(profile.configPath, 'utf8'));
  const matches = !!after && after.length === list.length && after.every((name, i) => name === list[i]);
  if (res.ok && matches) return;
  await rewriteUserFile(profile.configPath, before);
  const why = res.ok ? 'hermes left config.yaml unreadable or wrong' : (res.err.trim() || res.out.trim()).split('\n')[0] || 'config write failed';
  throw new Error(`${why}; config.yaml was restored`);
}

async function readLedger(): Promise<Ledger> {
  try {
    const parsed = JSON.parse(await readFile(join(getDataDir(), LEDGER_FILE), 'utf8')) as Ledger;
    return parsed && typeof parsed.profiles === 'object' ? parsed : { profiles: {} };
  } catch {
    return { profiles: {} };
  }
}

async function writeLedger(ledger: Ledger): Promise<void> {
  const dir = await ensureDataDir();
  await atomicWriteFile(join(dir, LEDGER_FILE), `${JSON.stringify(ledger, null, 2)}\n`, 0o600);
}

/** The profiles whose list still carries what `applyHermesPaneEnv` added. */
export async function hermesPaneEnvProfiles(): Promise<string[]> {
  return Object.keys((await readLedger()).profiles);
}

export interface PaneEnvResult {
  configured: string[];
  failed: { profile: string; error: string }[];
}

/** Adds the pane variables to every profile's list. Idempotent. */
export async function applyHermesPaneEnv(bin?: string | null): Promise<PaneEnvResult> {
  const result: PaneEnvResult = { configured: [], failed: [] };
  const profiles = hermesProfiles();
  if (profiles.length === 0) return result;
  const hermes = bin ?? (await agentCommandPath('hermes'));
  if (!hermes) {
    result.failed.push({ profile: '*', error: 'hermes is not on the PATH' });
    return result;
  }
  const ledger = await readLedger();
  for (const profile of profiles) {
    const { name } = profile;
    try {
      const { next, added } = mergePassthrough(await getList(hermes, name), PANE_ENV_NAMES);
      if (added.length > 0) {
        await setList(hermes, profile, next);
        const previous = ledger.profiles[name]?.added ?? [];
        ledger.profiles[name] = { added: [...new Set([...previous, ...added])], at: new Date().toISOString() };
        await writeLedger(ledger);
      }
      result.configured.push(name);
    } catch (error) {
      result.failed.push({ profile: name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  statusCache = null;
  return result;
}

/** Takes out exactly what `applyHermesPaneEnv` added, then the ledger. */
export async function rollbackHermesPaneEnv(bin?: string | null): Promise<PaneEnvResult> {
  const result: PaneEnvResult = { configured: [], failed: [] };
  const ledger = await readLedger();
  const names = Object.keys(ledger.profiles);
  if (names.length === 0) return result;
  const hermes = bin ?? (await agentCommandPath('hermes'));
  const present = new Map(hermesProfiles().map((p) => [p.name, p]));
  for (const name of names) {
    const added = ledger.profiles[name]?.added ?? [];
    const profile = present.get(name);
    // A profile deleted since has no list left to clean.
    if (!profile) {
      delete ledger.profiles[name];
      continue;
    }
    try {
      if (!hermes) throw new Error('hermes is not on the PATH');
      const current = await getList(hermes, name);
      const next = rollbackPassthrough(current, added);
      if (next.length !== current.length) await setList(hermes, profile, next);
      result.configured.push(name);
      delete ledger.profiles[name];
    } catch (error) {
      result.failed.push({ profile: name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (Object.keys(ledger.profiles).length === 0) {
    await unlink(join(getDataDir(), LEDGER_FILE)).catch(() => {});
  } else {
    await writeLedger(ledger);
  }
  statusCache = null;
  return result;
}
