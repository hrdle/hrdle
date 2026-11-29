/**
 * HerdrService — workspace-level operations on the herdr backend.
 *
 * A Hrdle workspace is a herdr workspace. Its public id is the workspace
 * label (falling back to workspace_id); the wire still calls this the
 * "session id" until the API rename lands. herdr's agent.list response is
 * authoritative for the agent provider and native session identity of each
 * pane (that "session" is the agent conversation, a different concept).
 */

import { isAgentProvider, type AgentProvider, type AgentSessionMissing, type TabInfo } from '../../../shared/types';
import { piSessionIdFromPath } from './pi';
import { hermesPaneBinding, type HermesPaneRef } from './hermes-pane-binding';
import {
  herdrRpc,
  listPanes,
  listTabs,
  listWorkspaces,
  readPaneText,
  renameWorkspace as renameHerdrWorkspace,
  sendPaneKeys,
  toHerdrPaneId,
  toTmuxPaneId,
  type HerdrAgentStatus,
  type HerdrWorkspace,
} from './herdr-client';
import { herdrControlSessions } from './herdr-control';

/** Between keys pressed in turn: long enough that a TUI reads two keys, not one sequence. */
const KEY_GAP_MS = 120;

/** How long an agent TUI is given to turn a pasted image path into an attachment. */
const IMAGE_PASTE_SETTLE_MS = 600;

interface HerdrPaneInfo {
  paneId: string;
  command: string;
  path: string;
  agent?: AgentProvider;
  agentSessionId?: string;
  agentSessionMissing?: AgentSessionMissing;
  agentStatus?: HerdrAgentStatus;
  isActive: boolean;
  /** Tab the pane belongs to. `panes` spans every tab of the workspace. */
  tabId?: string;
  /** User-given name from `herdr pane rename`, absent until they set one. */
  label?: string;
  pid?: number;
}

export interface WorkspaceInfo {
  id: string;
  name: string;
  instanceId?: string;
  createdAt: string;
  currentCommand?: string;
  agent?: AgentProvider;
  currentPath?: string;
  preview?: string;
  panes?: HerdrPaneInfo[];
  /** Native agent session id (e.g. Claude conversation UUID) reported by the
   *  herdr agent integration hook. Authoritative for .jsonl matching — two
   *  sessions in the same workingDir stay distinguishable. */
  agentSessionId?: string;
  /** herdr's own agent detection, verified against Claude 2.x on herdr 0.7.3:
   *  `working` while it responds, `blocked` while a TUI prompt waits on the
   *  user (AskUserQuestion / permission), `idle` before a turn, `done` after
   *  one, `unknown` when no agent is on the pane. Drives the indicator, so
   *  hooks no longer have to report every state transition. */
  agentStatus?: HerdrAgentStatus;
  /** Tabs of this workspace, present only when it has more than one tab. */
  tabs?: TabInfo[];
  activeTabId?: string;
}

export interface HerdrAgentRecord {
  pane_id?: string;
  agent?: string;
  agent_status?: HerdrAgentStatus;
  agent_session?: { kind?: string; value?: string };
}

export interface HerdrAgentPane {
  agent: AgentProvider;
  sessionId?: string;
  /** Why `sessionId` is absent, when that is known. */
  sessionMissing?: AgentSessionMissing;
  status?: HerdrAgentStatus;
}

/**
 * Hermes panes take their session from Hermes's own record of the pane each
 * session started in (`hermes-pane-binding.ts`), not from herdr: herdr's
 * report comes from the one gateway process every session runs in, so it
 * names whichever pane that gateway was started from - and its working/idle
 * status the same way. Only when the binding cannot be read here does
 * herdr's report stand.
 */
export function applyHermesBindings(
  agentPanes: Map<string, HerdrAgentPane>,
  panes: HermesPaneRef[],
  resolve: (panes: HermesPaneRef[]) => Map<string, { sessionId?: string; missing?: AgentSessionMissing; working?: boolean }> | undefined,
): void {
  if (panes.length === 0) return;
  const bindings = resolve(panes);
  for (const { paneId } of panes) {
    const pane = agentPanes.get(paneId);
    if (!pane) continue;
    if (!bindings) {
      if (!pane.sessionId) pane.sessionMissing = 'hermes-unsupported';
      continue;
    }
    const binding = bindings.get(paneId);
    pane.sessionId = binding?.sessionId;
    pane.sessionMissing = binding?.sessionId ? undefined : binding?.missing;
    // herdr's status for the pane is the gateway's, so it reads idle mid-turn.
    if (binding?.working) pane.status = 'working';
  }
}

export function indexHerdrAgentPanes(
  agents: HerdrAgentRecord[],
): Map<string, HerdrAgentPane> {
  const map = new Map<string, HerdrAgentPane>();
  for (const record of agents) {
    if (!record.pane_id || !record.agent || !isAgentProvider(record.agent)) continue;
    map.set(record.pane_id, {
      agent: record.agent,
      sessionId:
        record.agent_session?.kind === 'id' && record.agent_session.value
          ? record.agent_session.value
          : // pi's integration reports the session file rather than an id; the
            // file is named after the id, so this is the same address.
            record.agent === 'pi' && record.agent_session?.kind === 'path' && record.agent_session.value
            ? piSessionIdFromPath(record.agent_session.value)
            : undefined,
      status: record.agent_status,
    });
  }
  return map;
}

export function herdrPaneCommand(leader: string, agentPane?: HerdrAgentPane): string {
  return agentPane?.agent ?? leader.split(/\s+/)[0]?.split('/').pop() ?? '';
}

/**
 * A session's address: herdr's own workspace id.
 *
 * This used to be the workspace *label*, which is text a person edits. The
 * naming convention in CLAUDE.md has every agent rename its workspace at least
 * twice per task, so a session's address changed mid-conversation, by policy:
 * on 2026-08-06 ten spoken replies in a row 404'd against a name that had just
 * been rewritten, and the next thing said went to a different session. Two
 * workspaces sharing a name was worse than that - `find` took the first, and
 * the caller got a 200 with no way to know which one had received the text.
 */
function workspaceSessionId(ws: HerdrWorkspace): string {
  return ws.workspace_id;
}

/** What a person sees and calls it. Empty labels fall back to the id. */
function workspaceDisplayName(ws: HerdrWorkspace): string {
  return ws.label && ws.label.trim() !== '' ? ws.label : ws.workspace_id;
}

/**
 * Workspaces carrying a given label. Exported for the metadata migration,
 * which has to answer the same question about keys stored under a label.
 */
export function workspacesLabelled(
  workspaces: HerdrWorkspace[],
  label: string,
): HerdrWorkspace[] {
  return workspaces.filter((w) => (w.label ?? '').trim() === label);
}

/**
 * The session an address names, over an already-built session list.
 *
 * Same rule as `resolveWorkspace` — id first, then name, and an ambiguous name
 * resolves to nothing — for the routes that answer from `listWorkspaces()`
 * rather than going back to herdr. `ambiguous` is separated out so a caller can
 * say *why* it found nothing.
 */
export function findSessionByAddress<T extends { id: string; name: string }>(
  sessions: T[],
  address: string,
): { session?: T; ambiguous: boolean } {
  const byId = sessions.find((s) => s.id === address);
  if (byId) return { session: byId, ambiguous: false };
  const named = sessions.filter((s) => s.name === address);
  if (named.length === 1) return { session: named[0], ambiguous: false };
  return { ambiguous: named.length > 1 };
}

/**
 * The one workspace called `label`, or null when none is - or when more than
 * one is, which is the case worth refusing rather than guessing at.
 */
export function resolveByLabel(
  workspaces: HerdrWorkspace[],
  label: string,
): HerdrWorkspace | null {
  const matches = workspacesLabelled(workspaces, label);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    console.warn(
      `[herdr] "${label}" names ${matches.length} workspaces (${matches
        .map((w) => w.workspace_id)
        .join(', ')}) - refusing to guess. Address it by workspace id.`,
    );
  }
  return null;
}

export class HerdrService {
  private listWorkspacesCache: { data: WorkspaceInfo[]; timestamp: number } | null = null;
  private static readonly LIST_WORKSPACES_CACHE_TTL = 2000;
  // pane process info cache (pane_id → foreground process snapshot)
  private processCmdCache = new Map<
    string,
    { leader: string; pid?: number; argv?: string[]; timestamp: number }
  >();
  private static readonly PROCESS_CMD_CACHE_TTL = 3000;

  /**
   * The workspace a session id names.
   *
   * The id is a workspace id, but a label is still accepted: it is
   * what a person types (`hrdle send local:dev:%1`), and it is what anything
   * holding an address from before the change still has - an ehpk on the
   * glasses cannot be migrated from this side.
   *
   * An ambiguous label resolves to **nothing**. Taking the first match is how
   * a message reaches the wrong session while the caller is told it succeeded,
   * and a refusal a person can see beats a delivery they cannot.
   */
  private async resolveWorkspace(sessionId: string): Promise<HerdrWorkspace | null> {
    try {
      const workspaces = await listWorkspaces();
      const byId = workspaces.find((w) => w.workspace_id === sessionId);
      if (byId) return byId;
      return resolveByLabel(workspaces, sessionId);
    } catch {
      return null;
    }
  }

  private async paneProcesses(
    herdrPaneId: string,
  ): Promise<{ leader: string; pid?: number; argv?: string[] }> {
    const cached = this.processCmdCache.get(herdrPaneId);
    if (cached && Date.now() - cached.timestamp < HerdrService.PROCESS_CMD_CACHE_TTL) {
      return cached;
    }
    try {
      const res = await herdrRpc<{
        process_info?: {
          shell_pid?: number;
          foreground_processes?: Array<{
            pid?: number;
            name?: string;
            argv?: string[];
            cmdline?: string;
          }>;
        };
      }>('pane.process_info', { pane_id: herdrPaneId });
      // The first foreground process is used only as the plain-shell command
      // and metrics PID. Agent identity comes exclusively from agent.list.
      const procs = res.process_info?.foreground_processes ?? [];
      const leaderProc = procs[0];
      const entry = {
        leader: leaderProc?.name || leaderProc?.cmdline || '',
        pid: typeof leaderProc?.pid === 'number' ? leaderProc.pid : undefined,
        argv: Array.isArray(leaderProc?.argv) ? leaderProc.argv : undefined,
        timestamp: Date.now(),
      };
      this.processCmdCache.set(herdrPaneId, entry);
      return entry;
    } catch {
      const entry = { leader: '', timestamp: Date.now() };
      this.processCmdCache.set(herdrPaneId, entry);
      return entry;
    }
  }

  /**
   * pane_id → agent provider + native session id, as reported by herdr.
   * The provider is available from herdr's runtime detection; sessionId is
   * present only when that provider's herdr integration is installed.
   */
  private async listAgentPanes(): Promise<Map<string, HerdrAgentPane>> {
    try {
      const res = await herdrRpc<{ agents?: HerdrAgentRecord[] }>('agent.list', {});
      return indexHerdrAgentPanes(res.agents ?? []);
    } catch {
      // enrichment only
    }
    return new Map();
  }

  async listWorkspaces(): Promise<WorkspaceInfo[]> {
    if (
      this.listWorkspacesCache &&
      Date.now() - this.listWorkspacesCache.timestamp < HerdrService.LIST_WORKSPACES_CACHE_TTL
    ) {
      return this.listWorkspacesCache.data;
    }

    try {
      const [workspaces, allPanes, agentPanes] = await Promise.all([
        listWorkspaces(),
        listPanes(),
        this.listAgentPanes(),
      ]);
      const hermesPanes: HermesPaneRef[] = await Promise.all(
        allPanes
          .filter((p) => agentPanes.get(p.pane_id)?.agent === 'hermes')
          .map(async (p) => ({
            paneId: p.pane_id,
            workspaceId: p.workspace_id,
            argv: (await this.paneProcesses(p.pane_id)).argv,
          })),
      );
      applyHermesBindings(agentPanes, hermesPanes, (panes) => hermesPaneBinding.resolve(panes));

      const result: WorkspaceInfo[] = await Promise.all(
        workspaces.map(async (ws) => {
          // Every pane of the workspace, tagged with the tab it belongs to.
          //
          // The terminal view renders one tab, and the list used to be filtered
          // to match it. But listing and rendering are different questions:
          // a pane in another tab is still a running agent with its own
          // conversation, and hiding it from the list made it unreachable
          // rather than merely off-screen. Consumers that describe the terminal
          // — preview, the representative agent, the pane count on a card —
          // stay on the active tab via `activeWsPanes` below; consumers that
          // enumerate agents get all of them and can tell which is which from
          // `tabId`.
          const wsPanes = allPanes.filter((p) => p.workspace_id === ws.workspace_id);
          const activeWsPanes = ws.active_tab_id
            ? wsPanes.filter((p) => p.tab_id === ws.active_tab_id)
            : wsPanes;
          const panes: HerdrPaneInfo[] = await Promise.all(
            wsPanes.map(async (p) => {
              const tmuxId = toTmuxPaneId(p.pane_id) ?? p.pane_id;
              const { leader, pid } = await this.paneProcesses(p.pane_id);
              const agentPane = agentPanes.get(p.pane_id);
              return {
                paneId: tmuxId,
                command: herdrPaneCommand(leader, agentPane),
                path: p.foreground_cwd || p.cwd || '',
                agent: agentPane?.agent,
                agentSessionId: agentPane?.sessionId,
                agentSessionMissing: agentPane?.sessionMissing,
                agentStatus: agentPane?.status ?? p.agent_status,
                isActive: p.focused,
                tabId: p.tab_id,
                label: p.label,
                pid,
              };
            }),
          );

          // Keep the representative session fields paired to one pane, and to a
          // pane the terminal is actually showing — a workspace summarised by
          // an agent in a tab nobody is looking at describes the wrong thing.
          const activeTabIds = new Set(activeWsPanes.map((p) => toTmuxPaneId(p.pane_id) ?? p.pane_id));
          const shownPanes = panes.filter((p) => activeTabIds.has(p.paneId));
          const agentPane =
            shownPanes.find((p) => p.isActive && p.agent) ?? shownPanes.find((p) => p.agent);
          const agent = agentPane?.agent;

          const rootPane = activeWsPanes[0];
          const rootHerdrId = rootPane?.pane_id;
          let preview: string | undefined;
          if (rootHerdrId) {
            const text = await readPaneText(rootHerdrId, 'recent', 15);
            if (text) {
              preview =
                text
                  .split('\n')
                  .map((l) => l.trim())
                  .filter((l) => l.length > 0)
                  .slice(-3)
                  .join(' ')
                  .slice(0, 100) || undefined;
            }
          }

          const currentPath = agentPane?.path ?? rootPane?.foreground_cwd ?? rootPane?.cwd;
          const agentSessionId = agentPane?.agentSessionId;
          // `blocked` anywhere in the workspace wins: an agent waiting on a
          // prompt is the state the user has to act on, even if the split it
          // sits in isn't the one we matched an agent process to.
          // Also the terminal's view: a badge on the card saying "blocked" while
          // the tab on screen is idle sends the reader looking for something
          // that is not there. The blocked pane still says so on its own row.
          const agentStatus: HerdrAgentStatus | undefined = activeWsPanes.some(
            (p) => p.agent_status === 'blocked',
          )
            ? 'blocked'
            : agentPane?.agentStatus;

          // Tabs: a multi-tab workspace needs tab.list for real labels/counts;
          // the common single-tab case is derived from active_tab_id with no
          // extra RPC. Always populated (even for one tab) so the UI can offer
          // "new tab" and show the active tab without a chicken-and-egg gate.
          let tabs: TabInfo[] | undefined;
          if ((ws.tab_count ?? 1) > 1) {
            const herdrTabs = await listTabs(ws.workspace_id);
            if (herdrTabs.length > 0) {
              tabs = herdrTabs
                .slice()
                .sort((a, b) => a.number - b.number)
                .map((t) => ({
                  id: t.tab_id,
                  label: t.label || String(t.number),
                  paneCount: t.pane_count ?? 0,
                  active: t.tab_id === ws.active_tab_id,
                }));
            }
          } else if (ws.active_tab_id) {
            const num = ws.active_tab_id.match(/:t([0-9A-Za-z]+)$/)?.[1] ?? '1';
            tabs = [
              { id: ws.active_tab_id, label: num, paneCount: activeWsPanes.length, active: true },
            ];
          }

          return {
            id: workspaceSessionId(ws),
            name: workspaceDisplayName(ws),
            instanceId: ws.workspace_id,
            createdAt: new Date(0).toISOString(),
            currentCommand: agent ?? panes[0]?.command,
            agent,
            currentPath,
            preview,
            panes,
            agentSessionId,
            agentStatus,
            tabs,
            activeTabId: ws.active_tab_id,
          };
        }),
      );

      this.listWorkspacesCache = { data: result, timestamp: Date.now() };
      return result;
    } catch {
      return [];
    }
  }

  async capturePane(sessionId: string, lines: number = 15): Promise<string | null> {
    const ws = await this.resolveWorkspace(sessionId);
    if (!ws) return null;
    try {
      const panes = await listPanes(ws.workspace_id);
      const root = panes[0];
      if (!root) return null;
      return await readPaneText(root.pane_id, 'recent', lines);
    } catch {
      return null;
    }
  }

  async capturePreview(sessionId: string, lines: number = 5): Promise<string | null> {
    const text = await this.capturePane(sessionId, lines);
    if (!text) return null;
    const cleaned = text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .slice(-3)
      .join(' ')
      .slice(0, 100);
    return cleaned || null;
  }

  async captureScrollback(sessionId: string, lines: number = 1000): Promise<string | null> {
    return this.capturePane(sessionId, Math.min(lines, 1000));
  }

  invalidateCache(): void {
    this.listWorkspacesCache = null;
    this.processCmdCache.clear();
  }

  async createWorkspace(name: string, cwd?: string): Promise<string> {
    return (await this.createWorkspaceWithRoot(name, cwd)).workspaceId;
  }

  /** Also answers the root pane, which is where an agent gets started. */
  async createWorkspaceWithRoot(
    name: string,
    cwd?: string,
  ): Promise<{ workspaceId: string; rootPaneId?: string }> {
    this.invalidateCache();
    const res = await herdrRpc<{
      workspace?: { workspace_id?: string };
      root_pane?: { pane_id?: string };
    }>('workspace.create', {
      label: name,
      cwd: cwd ?? (process.env.HOME || '/tmp'),
    });
    const workspaceId = res?.workspace?.workspace_id;
    if (!workspaceId) throw new Error('herdr workspace.create returned no workspace id');
    return { workspaceId, rootPaneId: res?.root_pane?.pane_id };
  }

  /**
   * Move a session's workspace to `targetIndex` in herdr's workspace order.
   * herdr IS the session order — there is no hrdle-side order to keep in sync.
   *
   * herdr's `insert_index` means "insert before the workspace currently at
   * that index", evaluated against the list with the moved workspace still in
   * it. Moving backward (to a smaller index) therefore lands exactly on the
   * index, but moving forward lands one slot short, so compensate. Verified
   * against herdr 0.7.3/0.7.4: index 13 → insert 0 lands at 0; index 0 →
   * insert 5 lands at 4.
   */
  async moveWorkspace(sessionId: string, targetIndex: number): Promise<boolean> {
    const workspaces = await listWorkspaces();
    const target =
      workspaces.find((w) => w.workspace_id === sessionId) ??
      resolveByLabel(workspaces, sessionId);
    const current = target ? workspaces.indexOf(target) : -1;
    if (current === -1) return false;

    const clamped = Math.max(0, Math.min(targetIndex, workspaces.length - 1));
    if (clamped === current) return true;

    const insertIndex = current < clamped ? clamped + 1 : clamped;
    await herdrRpc('workspace.move', {
      workspace_id: workspaces[current].workspace_id,
      insert_index: insertIndex,
    });
    // The 2s list cache would otherwise serve the pre-move order back to the
    // very next sessions push and snap the dragged row back.
    this.invalidateCache();
    return true;
  }

  /**
   * Rename a session's workspace (its herdr label).
   *
   * This changes what the session is *called* and nothing about
   * where it *is*: the id is the workspace id, so subscriptions, relay items,
   * stored settings and anything else holding an address keep working across
   * the rename. The id is returned anyway, unchanged, because the caller was
   * written when a rename retired the old one.
   *
   * The clash check compares labels, not ids - two workspaces called the same
   * thing is exactly the state that makes a name ambiguous to address by.
   */
  async renameWorkspace(sessionId: string, name: string): Promise<string> {
    const ws = await this.resolveWorkspace(sessionId);
    if (!ws) {
      throw new Error(`Failed to rename session: workspace not found: ${sessionId}`);
    }
    await renameHerdrWorkspace(ws.workspace_id, name);
    this.invalidateCache();
    return ws.workspace_id;
  }

  async killWorkspace(sessionId: string): Promise<void> {
    this.invalidateCache();
    const ws = await this.resolveWorkspace(sessionId);
    if (!ws) {
      throw new Error(`Failed to kill session: workspace not found: ${sessionId}`);
    }
    await herdrRpc('workspace.close', { workspace_id: ws.workspace_id });
    // Reap the control session immediately. Left in the registry, it would
    // be handed out for a future same-name workspace while still bound to
    // the closed one (blank viewports, dead-pane controller spawn loops).
    herdrControlSessions.get(sessionId)?.terminate('workspace closed');
  }

  async workspaceExists(sessionId: string): Promise<boolean> {
    return (await this.resolveWorkspace(sessionId)) !== null;
  }

  /**
   * Submit a prompt to the agent in one pane, the way herdr submits one.
   *
   * `agent.prompt` honours the pane's own bracketed-paste mode and goes over
   * the RPC socket, so it takes no pane control stream - the pane can stay on
   * screen in herdr, or in another Hrdle, while this writes to it.
   *
   * Images go in first, each pasted on its own: an agent TUI turns a paste
   * that is exactly a path to an image into an attachment (`[Image #1]` in
   * Claude Code), and leaves a path pasted together with other text as text.
   * The prompt that follows submits them with it.
   *
   * Returns `missing` when the session cannot be resolved and `no-agent` when
   * herdr reports no agent in the pane - checked before anything is pasted, so
   * a shell is not handed image paths.
   */
  async promptPane(
    sessionId: string,
    paneId: string,
    text: string,
    images: string[] = [],
  ): Promise<'ok' | 'missing' | 'no-agent'> {
    const ws = await this.resolveWorkspace(sessionId);
    if (!ws) return 'missing';
    const target = toHerdrPaneId(ws.workspace_id, paneId);
    const { agents = [] } = await herdrRpc<{ agents?: Array<{ pane_id?: string; agent?: string }> }>(
      'agent.list',
      {},
    );
    if (!agents.some((a) => a.pane_id === target && a.agent)) return 'no-agent';
    for (const path of images) {
      await herdrRpc('pane.send_text', { pane_id: target, text: `\x1b[200~${path}\x1b[201~` });
      // The TUI reads the file to make the attachment; text arriving before it
      // has would land in front of the placeholder rather than after it.
      await new Promise((r) => setTimeout(r, IMAGE_PASTE_SETTLE_MS));
    }
    await herdrRpc('agent.prompt', { target, text: images.length ? ` ${text}` : text });
    return 'ok';
  }

  /** The herdr pane id for a session's pane, or null when the session is gone. */
  async herdrPaneOf(sessionId: string, paneId: string): Promise<string | null> {
    const ws = await this.resolveWorkspace(sessionId);
    return ws ? toHerdrPaneId(ws.workspace_id, paneId) : null;
  }

  /** Press named keys in one pane, without taking its control stream. */
  async pressPaneKeys(sessionId: string, paneId: string, keys: string[]): Promise<'ok' | 'missing'> {
    const ws = await this.resolveWorkspace(sessionId);
    if (!ws) return 'missing';
    // One key per write: a TUI reading two keys from one write sees a
    // sequence (Esc Esc arrives as Alt+Esc), and Claude Code drops a batch.
    const target = toHerdrPaneId(ws.workspace_id, paneId);
    for (const [i, key] of keys.entries()) {
      if (i > 0) await new Promise((r) => setTimeout(r, KEY_GAP_MS));
      await sendPaneKeys(target, [key]);
    }
    return 'ok';
  }

  /**
   * Why an address resolves to nothing, for the paths that deliver something.
   *
   * `missing` and `ambiguous` are both "it did not arrive", but they are not
   * the same instruction to whoever is holding the microphone: one means the
   * session is gone, the other means say which one. Reporting both as 404
   * Session not found is how the caller ends up retyping a name that will
   * never work.
   */
  async addressStatus(sessionId: string): Promise<'ok' | 'ambiguous' | 'missing'> {
    try {
      const workspaces = await listWorkspaces();
      if (workspaces.some((w) => w.workspace_id === sessionId)) return 'ok';
      const named = workspacesLabelled(workspaces, sessionId);
      if (named.length === 1) return 'ok';
      return named.length > 1 ? 'ambiguous' : 'missing';
    } catch {
      return 'missing';
    }
  }
}
