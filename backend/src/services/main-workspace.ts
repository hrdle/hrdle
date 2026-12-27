/**
 * Keeping the main's workspace in place: present, first in the session order, and
 * running Claude Code in the main's folder.
 *
 * The workspace is found by its folder, not remembered by id. herdr reuses a
 * closed workspace's id after a restart, so a stored id can name an unrelated
 * workspace; the id kept in the settings is only a hint for choosing among
 * several in the same folder.
 */

import { realpathSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeProjectDirName } from '../utils/claude-project-path';
import { mainGreeting, prepareMainFolder } from './main-folder';
import { composeGreeting } from './main-greeting';
import {
  loadMainSettings,
  mainAvailable,
  type MainSettings,
  resolveMainFolder,
  updateMainSettings,
} from './main-settings';
import { MainStarts, type StartTurn } from './main-starts';

export interface MainCandidate {
  id: string;
  currentPath?: string;
  agentSessionId?: string;
  /** `paneRef` is what `agent.start` takes; absent in a list that only marks the main. */
  blocks?: Array<{ path: string; agent?: string; paneRef?: string; blockId?: string; agentSessionId?: string }>;
}

/**
 * The folder as herdr will report it. A pane's cwd is the resolved path, so a
 * folder reached through a symlink would never match the workspace made for
 * it, and the repair below would make another one on every list push.
 */
function canonical(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch {
    return folder;
  }
}

function samePath(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const path = a.replace(/\/+$/, '');
  return path === b || path === canonical(b);
}

function inFolder(ws: MainCandidate, folder: string): boolean {
  return samePath(ws.currentPath, folder) || (ws.blocks ?? []).some((p) => samePath(p.path, folder));
}

function claudeInFolder(ws: MainCandidate, folder: string): boolean {
  return (ws.blocks ?? []).some((p) => p.agent === 'claude' && samePath(p.path, folder));
}

/**
 * The workspace that is the main: the remembered one while it is still in the
 * folder, else the first with Claude Code there, else the first there at all.
 */
export function findMainWorkspace<T extends MainCandidate>(
  workspaces: readonly T[],
  folder: string,
  hintId?: string,
): T | undefined {
  const hinted = hintId ? workspaces.find((w) => w.id === hintId) : undefined;
  if (hinted && inFolder(hinted, folder)) return hinted;
  return workspaces.find((w) => claudeInFolder(w, folder)) ?? workspaces.find((w) => inFolder(w, folder));
}

export interface MainWorkspaceDeps {
  listWorkspaces(): Promise<MainCandidate[]>;
  createWorkspace(label: string, cwd: string): Promise<{ workspaceId: string; rootPaneRef?: string }>;
  startClaude(blockId: string, args: string[]): Promise<void>;
  closeWorkspace(workspaceId: string): Promise<void>;
  moveToTop(workspaceId: string): Promise<void>;
  /** The id of the conversation last written to in the folder. */
  latestConversation(folder: string): Promise<string | undefined>;
  invalidate(): void;
  /** Migration: delete with commands/herdr-paths.ts. */
  herdrStillRuns(): Promise<boolean>;
}

export const MAIN_WORKSPACE_LABEL = 'main';

export interface EnsureResult {
  workspaceId: string;
  created: boolean;
}

const starts = new MainStarts();

/**
 * Find or create the main's workspace and put it first.
 *
 * `startIfIdle`: also start Claude Code in a found workspace that has no agent
 * in the folder. Done when the switch is turned on and when the server starts,
 * not on every list build - a person who quit the agent on purpose would
 * otherwise have it restarted under them every five seconds.
 *
 * Null when it made nothing, `turn` having been taken over among the reasons.
 */
export async function ensureMainWorkspaceWith(
  folder: string,
  hintId: string | undefined,
  deps: MainWorkspaceDeps,
  opts: { startIfIdle: boolean },
  turn: StartTurn,
  registry: MainStarts = starts,
): Promise<EnsureResult | null> {
  const workspaces = await deps.listWorkspaces();
  const pending = registry.pending(workspaces);
  // A session just resumed into the folder may not be there yet by its path.
  const found =
    findMainWorkspace(workspaces, folder, hintId) ?? workspaces.find((w) => pending.some((p) => p.sessionId === w.id));

  // `--continue` only when there is something to continue: Claude Code exits
  // with "No conversation found to continue" otherwise, and the workspace
  // would come up on a bare shell.
  const start = async (sessionId: string, paneRef: string, blockId?: string): Promise<boolean> => {
    const latest = await deps.latestConversation(folder);
    if (!turn.claim({ sessionId, blockId, conversationId: latest, guessed: !!latest })) return false;
    try {
      await deps.startClaude(paneRef, latest ? ['--continue'] : []);
    } catch (err) {
      turn.failed();
      throw err;
    }
    return true;
  };

  if (!found) {
    // herdr may still hold the main, with Claude open on the conversation a
    // new one would --continue: two processes on one transcript. It comes
    // across with `hrdle migrate-rex`, which waits for herdr to stop.
    if (await deps.herdrStillRuns()) return null;
    if (!turn.held()) return null;
    const { workspaceId, rootPaneRef } = await deps.createWorkspace(MAIN_WORKSPACE_LABEL, folder);
    deps.invalidate();
    await deps.moveToTop(workspaceId);
    if (rootPaneRef && !(await start(workspaceId, rootPaneRef))) {
      await deps.closeWorkspace(workspaceId);
      return null;
    }
    return { workspaceId, created: true };
  }

  if (workspaces.indexOf(found) !== 0) await deps.moveToTop(found.id);
  if (opts.startIfIdle && !claudeInFolder(found, folder) && pending.length === 0) {
    const pane = (found.blocks ?? []).find((p) => samePath(p.path, folder) && !p.agent && p.paneRef);
    if (pane?.paneRef) await start(found.id, pane.paneRef, pane.blockId);
  }
  return { workspaceId: found.id, created: false };
}

const GREETING_WAIT_MS = 30 * 60_000;

/** The command is typed into the pane's shell. A start with nothing to
 * continue is the main's first, and it is asked to introduce itself. */
async function startClaude(paneRef: string, args: string[]): Promise<void> {
  const { rexBackend } = await import('./backend/rex');
  const { rexClient } = await import('./rex/rex-client');
  const { splitPaneRef } = await import('./rex/rex-ids');
  const ids = splitPaneRef(paneRef);
  if (!ids) return;
  await rexClient.blockCall(ids.sessionId, ids.blockId, 'write', { data: `${['command', 'claude', ...args].join(' ')}\r` });
  if (args.length > 0) return;
  void (async () => {
    const text = mainGreeting();
    if (!text) return;
    const deadline = Date.now() + GREETING_WAIT_MS;
    // A new folder opens on the trust question, answered in the chat first.
    while (Date.now() < deadline) {
      const r = await rexBackend.waitForAgent(ids.sessionId, ids.blockId);
      if (r.ready && !r.blocked) {
        await rexBackend.prompt(ids.sessionId, ids.blockId, composeGreeting(text));
        return;
      }
      await new Promise((res) => setTimeout(res, 2_000));
    }
  })().catch((err) => console.warn('[main] could not send the greeting:', err instanceof Error ? err.message : err));
}

async function latestClaudeConversation(folder: string): Promise<string | undefined> {
  const dir = join(homedir(), '.claude', 'projects', claudeProjectDirName(folder));
  const names = await readdir(dir).catch(() => []);
  let latest: { id: string; at: number } | undefined;
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const at = await stat(join(dir, name)).then((s) => s.mtimeMs, () => 0);
    if (!latest || at > latest.at) latest = { id: name.slice(0, -'.jsonl'.length), at };
  }
  return latest?.id;
}

async function defaultDeps(): Promise<MainWorkspaceDeps> {
  // Imported here: session-list imports this module, and the backend sits under session-list.
  const { backend } = await import('./backend');
  return {
    async listWorkspaces() {
      const list = await backend.listSessions();
      return list.map((ws) => ({
        id: ws.id,
        currentPath: ws.currentPath,
        agentSessionId: ws.agentSessionId,
        blocks: ws.blocks?.map((p) => ({
          blockId: p.blockId,
          agentSessionId: p.agentSessionId,
          path: p.path,
          agent: p.agent,
          paneRef: backend.paneRefIn(ws.id, p.blockId),
        })),
      }));
    },
    createWorkspace: async (label, cwd) => {
      const { sessionId, rootPaneId } = await backend.createSession(label, cwd);
      return { workspaceId: sessionId, rootPaneRef: rootPaneId ? backend.paneRefIn(sessionId, rootPaneId) : undefined };
    },
    startClaude,
    closeWorkspace: (workspaceId) => backend.closeSession(workspaceId),
    async moveToTop(workspaceId) {
      await backend.moveSession(workspaceId, 0);
    },
    latestConversation: latestClaudeConversation,
    invalidate: () => backend.invalidate(),
    herdrStillRuns: async () => (await import('../commands/herdr-paths')).herdrIsRunning(),
  };
}

let inflight: Promise<EnsureResult | null> | null = null;
let inflightOpts: { startIfIdle: boolean; prepareFolder: boolean } | null = null;
let lastFailureAt = 0;
let lastRepairAt = 0;
const RETRY_AFTER_FAILURE_MS = 30_000;
/** A repair that succeeded and still left the list without a main is not run again at once. */
const REPAIR_INTERVAL_MS = 30_000;
/** Longer than a resume takes while Rex answers at all. */
const RESUME_STUCK_MS = 60_000;
/** The browser gives a request up after 10 seconds, and the start comes on top. */
export const resumeWait = { ms: 6_000 };

/**
 * Prepare the folder and the workspace from the stored setting. One at a time:
 * a second caller while one runs gets the same answer rather than a second
 * workspace. Null when the main is off or unavailable.
 */
export function ensureMain(opts: { startIfIdle: boolean; prepareFolder: boolean }): Promise<EnsureResult | null> {
  if (inflight && inflightOpts) {
    // A repair from the list may be running on settings read before the main
    // was switched on, and does not write the folder: a caller asking for more
    // waits for it and then runs its own.
    const covered = (!opts.prepareFolder || inflightOpts.prepareFolder) && (!opts.startIfIdle || inflightOpts.startIfIdle);
    if (covered) return inflight;
    return inflight.catch(() => null).then(() => ensureMain(opts));
  }
  inflightOpts = opts;
  inflight = (async () => {
    if (!mainAvailable()) return null;
    const settings = await loadMainSettings();
    if (!settings.enabled) return null;
    const folder = resolveMainFolder(settings.folder);
    if (!folder) throw new Error(`main folder is not usable: ${settings.folder}`);
    if (opts.prepareFolder) await prepareMainFolder(folder);
    const deps = await defaultDeps();
    const turn = await starts.take(() => RESUME_STUCK_MS);
    let result: EnsureResult | null;
    try {
      result = await ensureMainWorkspaceWith(folder, settings.workspaceId, deps, opts, turn);
    } finally {
      turn.release();
    }
    if (!result) return null;
    if (result.workspaceId !== settings.workspaceId) {
      await updateMainSettings((s) => ({ ...s, workspaceId: result.workspaceId }));
    }
    return result;
  })()
    .catch((err) => {
      lastFailureAt = Date.now();
      throw err;
    })
    .finally(() => {
      inflight = null;
      inflightOpts = null;
    });
  return inflight;
}

/**
 * Resume a Claude conversation, unless it is one of the main's and the main has
 * it open or is opening it: the answer is then that session, and nothing is
 * started. `paths` say where the conversation belongs; anywhere but the main's
 * folder, `start` runs at once.
 *
 * `start` has to ask `claim` for its session right before it types, and to
 * type nothing when that answers false.
 */
export async function resumeBesideMain<S extends MainCandidate, T>(
  conversationId: string,
  paths: ReadonlyArray<string | undefined>,
  list: () => Promise<S[]>,
  start: (claim: (sessionId: string, blockId?: string) => boolean) => Promise<T>,
): Promise<{ open: S } | { started: T }> {
  const settings = mainAvailable() ? await loadMainSettings() : undefined;
  const folder = settings?.enabled ? resolveMainFolder(settings.folder) : null;
  if (!folder || !paths.some((p) => samePath(p, folder))) return { started: await start(() => true) };
  return starts.resume(conversationId, resumeWait.ms, list, (turn) =>
    start((sessionId, blockId) => turn.claim({ sessionId, blockId, conversationId, guessed: false })),
  );
}

/**
 * Which listed workspace is the main, for marking it in the list - and, when
 * there is none or it is not first, a repair started in the background. The
 * list build never waits on it; the next push shows the result.
 */
export async function mainWorkspaceIdIn(
  workspaces: ReadonlyArray<MainCandidate>,
  settings?: MainSettings,
): Promise<string | undefined> {
  if (!mainAvailable()) return undefined;
  starts.observe(workspaces);
  const s = settings ?? (await loadMainSettings());
  if (!s.enabled) return undefined;
  const folder = resolveMainFolder(s.folder);
  if (!folder) return undefined;
  const found = findMainWorkspace(workspaces, folder, s.workspaceId);
  const needsRepair = !found || workspaces.indexOf(found) !== 0;
  if (
    needsRepair &&
    !inflight &&
    Date.now() - lastFailureAt > RETRY_AFTER_FAILURE_MS &&
    Date.now() - lastRepairAt > REPAIR_INTERVAL_MS
  ) {
    lastRepairAt = Date.now();
    ensureMain({ startIfIdle: false, prepareFolder: false }).catch((err) => {
      console.warn('[main] could not prepare the main workspace:', err);
    });
  }
  return found?.id;
}
