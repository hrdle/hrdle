/**
 * What the main's folder is given - its rules, the new-space skill and the
 * files a space starts from - taken from the template repository rather than
 * written here, so that changing how the main behaves is a tag there and not a
 * release of this server.
 *
 * Three sources, newest first: a checkout named by `<BINARY>_SPACE_TEMPLATE_DIR`
 * (for working on the template), the newest tag fetched from GitHub and cached
 * in the data directory, and the copy bundled into the binary, which is what a
 * machine that cannot reach GitHub keeps using. A tag is taken only when its
 * `runtime` is the one this server speaks: the runtime is the contract with a
 * space's code and with the terminal the rules name (1 herdr, 2 Rex), and a
 * template written for another one would make spaces this server cannot run
 * or send the main to commands that are not there.
 */

import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { envVar, IDENTITY } from '../../../../shared/identity';
import { atomicWriteFile, ensureDataDir, getDataDir } from '../../utils/storage';
import { BUNDLED_FILES } from './bundled';

/** The space contract this server implements. Raise it with the template's when the contract changes. */
export const TEMPLATE_RUNTIME = 2;

export interface TemplateEntry {
  from: string;
  to: string;
}

export interface TemplateManifest {
  version: string;
  runtime: number;
  managed: TemplateEntry[];
  initial: TemplateEntry[];
  /**
   * Spaces put in the folder as examples, each under `spaces/<name>/`. Written
   * once per space and never again, even after it is deleted: a sample is the
   * person's the moment it lands (`main-folder.ts` keeps the record).
   */
  samples: TemplateEntry[];
  /**
   * What the main is asked when it starts in a folder with no conversation
   * yet: the file whose text is sent, so its first reply can show what it does.
   */
  greeting?: string;
  partials: Record<string, string>;
}

export interface TemplateBundle {
  manifest: TemplateManifest;
  /** By path in the template repository. */
  files: Record<string, string>;
}

export interface RenderedFile {
  /** Relative to the main's folder. */
  path: string;
  content: string;
}

const VERSION = /^\d+\.\d+\.\d+$/;
const SEGMENT = /^[A-Za-z0-9_.{}-]+$/;
const MAX_FILES = 64;
const MAX_FILE_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
/** How many tags back to look for one this server's runtime can use. */
const TAGS_TO_TRY = 5;

function safeRelative(path: string): boolean {
  if (!path || path.startsWith('/') || path.includes('\\')) return false;
  return path.split('/').every((s) => SEGMENT.test(s) && s !== '.' && s !== '..');
}

/**
 * Where each file may go. The template comes over the network, so it is held
 * to the folder it is about: managed files only under `.claude/`, files
 * written once only at the top of the folder.
 */
type EntryKind = 'managed' | 'initial' | 'samples';

/** A sample's file: directly inside a folder of `spaces/`, under a name a space may have. */
const SAMPLE_TARGET = /^spaces\/[a-z0-9][a-z0-9_-]{0,63}\/[^/]+$/;

function validTarget(to: string, kind: EntryKind): boolean {
  if (!safeRelative(to)) return false;
  if (kind === 'managed') return to.startsWith('.claude/');
  if (kind === 'samples') return SAMPLE_TARGET.test(to);
  return !to.includes('/');
}

/** The space a sample file belongs to. */
export function sampleSpaceOf(path: string): string {
  return path.split('/')[1];
}

function entries(value: unknown, kind: EntryKind): TemplateEntry[] {
  if (!Array.isArray(value)) throw new Error(`template.json: ${kind} is not a list`);
  return value.map((e) => {
    const from = (e as TemplateEntry)?.from;
    const to = (e as TemplateEntry)?.to;
    if (typeof from !== 'string' || !safeRelative(from)) throw new Error(`template.json: bad source ${from}`);
    if (typeof to !== 'string' || !validTarget(to, kind)) throw new Error(`template.json: bad target ${to}`);
    return { from, to };
  });
}

export function parseManifest(text: string): TemplateManifest {
  const raw = JSON.parse(text) as Record<string, unknown>;
  const version = raw.version;
  const runtime = raw.runtime;
  if (typeof version !== 'string' || !VERSION.test(version)) throw new Error('template.json: bad version');
  if (typeof runtime !== 'number' || !Number.isInteger(runtime)) throw new Error('template.json: bad runtime');
  const partials = raw.partials ?? {};
  if (typeof partials !== 'object' || partials === null) throw new Error('template.json: bad partials');
  for (const [name, from] of Object.entries(partials)) {
    if (!/^\w+$/.test(name) || typeof from !== 'string' || !safeRelative(from)) {
      throw new Error(`template.json: bad partial ${name}`);
    }
  }
  const greeting = raw.greeting;
  if (greeting !== undefined && (typeof greeting !== 'string' || !safeRelative(greeting))) {
    throw new Error('template.json: bad greeting');
  }
  const manifest = {
    ...(greeting ? { greeting } : {}),
    version,
    runtime,
    managed: entries(raw.managed, 'managed'),
    initial: entries(raw.initial ?? [], 'initial'),
    samples: entries(raw.samples ?? [], 'samples'),
    partials: partials as Record<string, string>,
  };
  if (sourcesOf(manifest).length > MAX_FILES) throw new Error('template.json: too many files');
  return manifest;
}

export function sourcesOf(manifest: TemplateManifest): string[] {
  return [
    ...new Set([
      ...manifest.managed.map((e) => e.from),
      ...manifest.initial.map((e) => e.from),
      ...manifest.samples.map((e) => e.from),
      ...(manifest.greeting ? [manifest.greeting] : []),
      ...Object.values(manifest.partials),
    ]),
  ];
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

/** A bundle whose manifest names files it does not carry is no bundle. */
function complete(manifest: TemplateManifest, files: Record<string, string>): TemplateBundle {
  for (const path of sourcesOf(manifest)) {
    if (typeof files[path] !== 'string') throw new Error(`template: ${path} is missing`);
  }
  return { manifest, files };
}

export const BUNDLED: TemplateBundle = (() => {
  const manifestText = BUNDLED_FILES['template.json'];
  if (!manifestText) throw new Error('the bundled template has no template.json');
  return complete(parseManifest(manifestText), { ...BUNDLED_FILES });
})();

export interface TemplateVars {
  server: string;
}

/**
 * The files as they go into the main's folder. `{{name}}` is a placeholder
 * when the name is known, and left alone otherwise, so a template that writes
 * `{{` for its own reasons is not mangled.
 */
export function renderTemplate(bundle: TemplateBundle, vars: TemplateVars): {
  managed: RenderedFile[];
  initial: RenderedFile[];
  samples: RenderedFile[];
  greeting: string | null;
} {
  const base: Record<string, string> = {
    product: IDENTITY.productName,
    binary: IDENTITY.binaryName,
    server: vars.server,
    version: bundle.manifest.version,
    runtime: String(bundle.manifest.runtime),
  };
  const fill = (text: string, values: Record<string, string>) =>
    text.replace(/\{\{(\w+)\}\}/g, (match, name: string) => values[name] ?? match);
  const values = { ...base };
  for (const [name, from] of Object.entries(bundle.manifest.partials)) {
    values[name] = fill(bundle.files[from] ?? '', base).replace(/\n+$/, '');
  }
  const render = (list: TemplateEntry[], kind: EntryKind) =>
    list.map((e) => {
      const path = posix.normalize(fill(e.to, values));
      if (!validTarget(path, kind)) throw new Error(`template: bad target ${path}`);
      return { path, content: fill(bundle.files[e.from] ?? '', values) };
    });
  return {
    managed: render(bundle.manifest.managed, 'managed'),
    initial: render(bundle.manifest.initial, 'initial'),
    samples: render(bundle.manifest.samples, 'samples'),
    greeting: bundle.manifest.greeting ? fill(bundle.files[bundle.manifest.greeting] ?? '', values).trim() || null : null,
  };
}

async function readBundleFrom(read: (path: string) => Promise<string>): Promise<TemplateBundle> {
  const manifest = parseManifest(await read('template.json'));
  const files: Record<string, string> = {};
  await Promise.all(
    sourcesOf(manifest).map(async (path) => {
      const text = await read(path);
      if (text.length > MAX_FILE_BYTES) throw new Error(`template: ${path} is too large`);
      files[path] = text;
    }),
  );
  return complete(manifest, files);
}

let current: TemplateBundle = BUNDLED;
let pinned = false;

export function currentTemplate(): TemplateBundle {
  return current;
}

function cachePath(): string {
  return join(getDataDir(), 'space-template.json');
}

function usable(bundle: TemplateBundle): boolean {
  return bundle.manifest.runtime === TEMPLATE_RUNTIME;
}

/**
 * Pick the template to start with: a checkout named by the environment, else
 * the cached tag when it is newer than the bundled copy (an update of this
 * server may bring a bundled copy newer than what was fetched last).
 */
export async function loadTemplate(): Promise<TemplateBundle> {
  const dir = process.env[envVar('SPACE_TEMPLATE_DIR')];
  if (dir) {
    current = await readBundleFrom((p) => readFile(join(dir, p), 'utf-8'));
    pinned = true;
    return current;
  }
  try {
    const cached = JSON.parse(await readFile(cachePath(), 'utf-8')) as TemplateBundle;
    const bundle = complete(parseManifest(JSON.stringify(cached.manifest)), cached.files);
    if (usable(bundle) && compareVersions(bundle.manifest.version, BUNDLED.manifest.version) > 0) current = bundle;
  } catch {
    // No cache yet, or one this server cannot read: the bundled copy stands.
  }
  return current;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

async function getText(fetchImpl: Fetch, url: string, accept?: string): Promise<string> {
  const res = await fetchImpl(url, {
    headers: accept ? { Accept: accept } : undefined,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

/**
 * The newest tag newer than `than` whose runtime this server speaks, or null.
 * A tag whose manifest disagrees with its own name is passed over: the version
 * recorded in a space would then not name the tag it came from.
 */
export async function fetchNewerTemplate(than: string, fetchImpl: Fetch = fetch): Promise<TemplateBundle | null> {
  const repo = IDENTITY.templateRepo;
  const tags = JSON.parse(
    await getText(fetchImpl, `https://api.github.com/repos/${repo}/tags?per_page=50`, 'application/vnd.github+json'),
  ) as Array<{ name?: string }>;
  const versions = tags
    .map((t) => /^v(\d+\.\d+\.\d+)$/.exec(t.name ?? '')?.[1])
    .filter((v): v is string => !!v && compareVersions(v, than) > 0)
    .sort((a, b) => compareVersions(b, a))
    .slice(0, TAGS_TO_TRY);
  for (const version of versions) {
    const base = `https://raw.githubusercontent.com/${repo}/v${version}/`;
    try {
      const bundle = await readBundleFrom((path) => getText(fetchImpl, base + path));
      if (bundle.manifest.version !== version || !usable(bundle)) continue;
      return bundle;
    } catch (err) {
      console.warn(`[template] v${version} is unusable:`, err instanceof Error ? err.message : err);
    }
  }
  return null;
}

/** Fetch a newer template and make it current. True when it changed. */
export async function refreshTemplate(fetchImpl: Fetch = fetch): Promise<boolean> {
  if (pinned) return false;
  const newer = await fetchNewerTemplate(current.manifest.version, fetchImpl);
  if (!newer) return false;
  await ensureDataDir();
  await atomicWriteFile(cachePath(), JSON.stringify(newer));
  current = newer;
  return true;
}

/** For tests: back to the bundled copy. */
export function resetTemplateForTest(): void {
  current = BUNDLED;
  pinned = false;
}
