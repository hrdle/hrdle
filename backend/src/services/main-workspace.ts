/**
 * Keeping the main's workspace in place: present, first in herdr's order, and
 * running Claude Code in the main's folder.
 *
 * The workspace is found by its folder, not remembered by id. herdr reuses a
 * closed workspace's id after a restart, so a stored id can name an unrelated
 * workspace; the id kept in the settings is only a hint for choosing among
 * several in the same folder.
 */

import { realpathSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeProjectDirName } from '../utils/claude-project-path';
import { promptAgent, type StartedAgent, startAgent, waitForAgentReady } from './agent-launch';
import { mainGreeting, prepareMainFolder } from './main-folder';
import { composeGreeting } from './main-greeting';
import {
  loadMainSettings,
  mainAvailable,
  type MainSettings,
  resolveMainFolder,
  updateMainSettings,
} from './main-settings';

export interface MainCandidate {
  id: string;
  currentPath?: string;
  /** `herdrPaneId` is what `agent.start` takes; absent in a list that only marks the main. */
  panes?: Array<{ path: string; agent?: string; herdrPaneId?: string }>;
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
  return samePath(ws.currentPath, folder) || (ws.panes ?? []).some((p) => samePath(p.path, folder));
}

function claudeInFolder(ws: MainCandidate, folder: string): boolean {
  return (ws.panes ?? []).some((p) => p.agent === 'claude' && samePath(p.path, folder));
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
  createWorkspace(label: string, cwd: string): Promise<{ workspaceId: string; rootPaneId?: string }>;
  startClaude(paneId: string, args: string[]): Promise<void>;
  moveToTop(workspaceId: string): Promise<void>;
  hasConversation(folder: string): Promise<boolean>;
  invalidate(): void;
}

export const MAIN_WORKSPACE_LABEL = 'main';

/**
 * `--continue` only when there is something to continue: Claude Code exits
 * with "No conversation found to continue" otherwise, and the new workspace
 * would come up on a bare shell.
 */
export async function claudeArgsFor(folder: string, deps: Pick<MainWorkspaceDeps, 'hasConversation'>): Promise<string[]> {
  return (await deps.hasConversation(folder)) ? ['--continue'] : [];
}

export interface EnsureResult {
  workspaceId: string;
  created: boolean;
}

/**
 * Find or create the main's workspace and put it first.
 *
 * `startIfIdle`: also start Claude Code in a found workspace that has no agent
 * in the folder. Done when the switch is turned on and when the server starts,
 * not on every list build - a person who quit the agent on purpose would
 * otherwise have it restarted under them every five seconds.
 */
export async function ensureMainWorkspaceWith(
  folder: string,
  hintId: string | undefined,
  deps: MainWorkspaceDeps,
  opts: { startIfIdle: boolean },
): Promise<EnsureResult> {
  const workspaces = await deps.listWorkspaces();
  const found = findMainWorkspace(workspaces, folder, hintId);

  if (!found) {
    const { workspaceId, rootPaneId } = await deps.createWorkspace(MAIN_WORKSPACE_LABEL, folder);
    deps.invalidate();
    await deps.moveToTop(workspaceId);
    if (rootPaneId) await deps.startClaude(rootPaneId, await claudeArgsFor(folder, deps));
    return { workspaceId, created: true };
  }

  if (workspaces.indexOf(found) !== 0) await deps.moveToTop(found.id);
  if (opts.startIfIdle && !claudeInFolder(found, folder)) {
    const pane = (found.panes ?? []).find((p) => samePath(p.path, folder) && !p.agent && p.herdrPaneId);
    if (pane?.herdrPaneId) await deps.startClaude(pane.herdrPaneId, await claudeArgsFor(folder, deps));
  }
  return { workspaceId: found.id, created: false };
}

const GREETING_WAIT_MS = 30 * 60_000;

async function greet(agent: StartedAgent): Promise<void> {
  try {
    const text = mainGreeting();
    if (!text) return;
    // A new folder opens on Claude Code's trust question, which the person
    // answers in the chat; the greeting waits for that rather than giving up.
    const deadline = Date.now() + GREETING_WAIT_MS;
    for (;;) {
      const ready = await waitForAgentReady({ ...agent, kind: 'claude' }, { timeoutMs: 60_000 });
      if (ready.ready && !ready.blocked) break;
      if ((ready.ready && ready.blocked) || (!ready.ready && ready.code === 'timeout')) {
        if (Date.now() > deadline) return;
        await new Promise((r) => setTimeout(r, 2_000));
        continue;
      }
      return;
    }
    await promptAgent(agent.name, composeGreeting(text));
  } catch (err) {
    console.warn('[main] could not send the greeting:', err instanceof Error ? err.message : err);
  }
}

/** Rex has no `agent.start`: the command is typed into the pane's shell. */
async function startClaudeOnRex(paneRef: string, args: string[]): Promise<void> {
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

async function hasClaudeConversation(folder: string): Promise<boolean> {
  try {
    const dir = join(homedir(), '.claude', 'projects', claudeProjectDirName(folder));
    return (await readdir(dir)).some((name) => name.endsWith('.jsonl'));
  } catch {
    return false;
  }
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
        panes: ws.panes?.map((p) => ({
          path: p.path,
          agent: p.agent,
          herdrPaneId: backend.paneRefIn(ws.id, p.paneId),
        })),
      }));
    },
    createWorkspace: async (label, cwd) => {
      const { sessionId, rootPaneId } = await backend.createSession(label, cwd);
      return { workspaceId: sessionId, rootPaneId };
    },
    async startClaude(paneId, args) {
      if (backend.kind === 'rex') {
        await startClaudeOnRex(paneId, args);
        return;
      }
      const agent = await startAgent({ paneId, kind: 'claude', args });
      // A start with nothing to continue is the main's first: it is asked to
      // introduce itself, so the person opens onto what it can do rather than
      // an empty chat. Not awaited - turning the main on answers at once.
      if (args.length === 0) void greet(agent);
    },
    async moveToTop(workspaceId) {
      await backend.moveSession(workspaceId, 0);
    },
    hasConversation: hasClaudeConversation,
    invalidate: () => backend.invalidate(),
  };
}

let inflight: Promise<EnsureResult | null> | null = null;
let inflightOpts: { startIfIdle: boolean; prepareFolder: boolean } | null = null;
let lastFailureAt = 0;
let lastRepairAt = 0;
const RETRY_AFTER_FAILURE_MS = 30_000;
/** A repair that succeeded and still left the list without a main is not run again at once. */
const REPAIR_INTERVAL_MS = 30_000;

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
    const result = await ensureMainWorkspaceWith(folder, settings.workspaceId, await defaultDeps(), opts);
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
 * Which listed workspace is the main, for marking it in the list - and, when
 * there is none or it is not first, a repair started in the background. The
 * list build never waits on it; the next push shows the result.
 */
export async function mainWorkspaceIdIn(
  workspaces: ReadonlyArray<MainCandidate>,
  settings?: MainSettings,
): Promise<string | undefined> {
  if (!mainAvailable()) return undefined;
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
