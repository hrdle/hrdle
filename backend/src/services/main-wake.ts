/**
 * Waking the main when another workspace needs the person: one blocked on a
 * question, or one whose label says its task is over. herdr reports both
 * without an agent reading anything, so nothing is spent until there is news.
 *
 * Not every finished turn: herdr marks a pane done after each reply, and a
 * main woken for every one of those would be busy all day for nothing.
 *
 * News is batched (the first item waits `BATCH_MS` for others), kept to the
 * latest per workspace, held while the main is working or waiting itself, and
 * re-checked before it goes out: a question answered in the meantime is no
 * longer news.
 */

import { IDENTITY } from '../../../shared/identity';
import { herdrRpc, listPanes, listWorkspaces } from './herdr-client';
import { addAgentStatusListener } from './herdr-agent-status';
import { loadMainSettings, mainAvailable, resolveMainFolder } from './main-settings';
import { findMainWorkspace } from './main-workspace';

export type WakeKind = 'blocked' | 'done' | 'interrupted';

export interface WorkspaceSnapshot {
  id: string;
  label: string;
  blocked: boolean;
}

export interface WakeItem {
  workspaceId: string;
  label: string;
  kind: WakeKind;
}

export interface MainState {
  id: string;
  /** The main's Claude Code pane, when one is running. */
  target?: string;
  /** Working or waiting on the person: news would interrupt it. */
  busy: boolean;
}

export const BATCH_MS = 30_000;
export const MAX_ITEMS = 10;
const SCAN_INTERVAL_MS = 15_000;

/**
 * The outcome a label announces. These are the suffixes of the workspace
 * naming convention the person's agents follow, so they are matched as data.
 */
export function labelOutcome(label: string): 'done' | 'interrupted' | null {
  if (/—\s*完了済\s*$/.test(label)) return 'done';
  if (/—\s*中断/.test(label)) return 'interrupted';
  return null;
}

/** What changed since the last look, as news. The main itself is never news. */
export function diffSnapshots(
  prev: ReadonlyMap<string, WorkspaceSnapshot>,
  next: WorkspaceSnapshot[],
  mainId: string,
): WakeItem[] {
  const items: WakeItem[] = [];
  for (const ws of next) {
    if (ws.id === mainId) continue;
    const before = prev.get(ws.id);
    if (!before) continue;
    if (ws.blocked && !before.blocked) {
      items.push({ workspaceId: ws.id, label: ws.label, kind: 'blocked' });
    }
    const outcome = labelOutcome(ws.label);
    if (outcome && (outcome !== labelOutcome(before.label) || ws.label !== before.label)) {
      items.push({ workspaceId: ws.id, label: ws.label, kind: outcome });
    }
  }
  return items;
}

const KIND_TEXT: Record<WakeKind, string> = {
  blocked: 'is waiting for an answer',
  done: 'marked its task done',
  interrupted: 'marked its task interrupted',
};

/**
 * The link the app opens a workspace from. Spelled out in the prompt itself:
 * the main reads its rules when it starts, so a rule added since has not
 * reached a main that has been running for days.
 */
export function workspaceLink(workspaceId: string): string {
  return `/?workspace=${encodeURIComponent(workspaceId)}`;
}

export function composeWakePrompt(items: WakeItem[]): string {
  const shown = items.slice(0, MAX_ITEMS);
  // A bracket in a label would end the link text early.
  const lines = shown.map(
    (i) => `- [${i.label.replace(/[[\]]/g, '')}](${workspaceLink(i.workspaceId)}): ${KIND_TEXT[i.kind]}`,
  );
  if (items.length > shown.length) lines.push(`- and ${items.length - shown.length} more`);
  return [
    `[${IDENTITY.binaryName}] News from other workspaces, sent automatically:`,
    ...lines,
    '',
    'Read what you need (`herdr pane read`), then tell me in a line or two what I need to know or decide. ' +
      'Mention each workspace as a Markdown link written exactly as above, so a tap opens it. If nothing needs me, say so in one line.',
  ].join('\n');
}

export interface MainWakerDeps {
  /** Null when the main is off or cannot be found right now. */
  scan(): Promise<{ main: MainState; workspaces: WorkspaceSnapshot[] } | null>;
  prompt(target: string, text: string): Promise<void>;
  now(): number;
}

export class MainWaker {
  private prev: Map<string, WorkspaceSnapshot> | null = null;
  private pending = new Map<string, WakeItem>();
  private firstAt: number | null = null;
  private ticking = false;

  constructor(private readonly deps: MainWakerDeps) {}

  /** Look once: record news, and deliver it if it has waited long enough and the main is free. */
  async tick(): Promise<'delivered' | 'held' | 'idle'> {
    if (this.ticking) return 'held';
    this.ticking = true;
    try {
      const seen = await this.deps.scan();
      if (!seen) {
        // A main switched off or gone forgets what it was told to watch, so
        // switching it back on does not replay a backlog.
        this.prev = null;
        this.pending.clear();
        this.firstAt = null;
        return 'idle';
      }
      const { main, workspaces } = seen;
      const byId = new Map(workspaces.map((w) => [w.id, w]));
      if (this.prev) {
        for (const item of diffSnapshots(this.prev, workspaces, main.id)) {
          // Re-inserted, so the latest news per workspace keeps the newest place.
          this.pending.delete(item.workspaceId);
          this.pending.set(item.workspaceId, item);
          this.firstAt ??= this.deps.now();
        }
      }
      this.prev = byId;

      for (const [id, item] of this.pending) {
        const ws = byId.get(id);
        const stale = !ws || (item.kind === 'blocked' && !ws.blocked);
        if (stale) this.pending.delete(id);
      }
      if (this.pending.size === 0) {
        this.firstAt = null;
        return 'idle';
      }
      if (this.firstAt === null || this.deps.now() - this.firstAt < BATCH_MS) return 'held';
      if (main.busy || !main.target) return 'held';

      const items = [...this.pending.values()];
      await this.deps.prompt(main.target, composeWakePrompt(items));
      this.pending.clear();
      this.firstAt = null;
      return 'delivered';
    } finally {
      this.ticking = false;
    }
  }
}

interface AgentListEntry {
  pane_id?: string;
  agent?: string;
}

async function scanHerdr(): Promise<{ main: MainState; workspaces: WorkspaceSnapshot[] } | null> {
  if (!mainAvailable()) return null;
  const settings = await loadMainSettings();
  if (!settings.enabled) return null;
  const folder = resolveMainFolder(settings.folder);
  if (!folder) return null;

  const [workspaces, panes, agentList] = await Promise.all([
    listWorkspaces(),
    listPanes(),
    herdrRpc<{ agents?: AgentListEntry[] }>('agent.list', {}),
  ]);
  const agentOf = new Map((agentList.agents ?? []).flatMap((a) => (a.pane_id ? [[a.pane_id, a.agent]] : [])));

  const candidates = workspaces.map((w) => ({
    id: w.workspace_id,
    panes: panes
      .filter((p) => p.workspace_id === w.workspace_id)
      .map((p) => ({ path: p.foreground_cwd || p.cwd, agent: agentOf.get(p.pane_id), herdrPaneId: p.pane_id })),
  }));
  const mainId = findMainWorkspace(candidates, folder, settings.workspaceId)?.id;
  if (!mainId) return null;

  const mainPane = panes.find((p) => p.workspace_id === mainId && agentOf.get(p.pane_id) === 'claude');
  const main: MainState = {
    id: mainId,
    target: mainPane?.pane_id,
    busy: mainPane ? mainPane.agent_status === 'working' || mainPane.agent_status === 'blocked' : true,
  };
  return {
    main,
    workspaces: workspaces.map((w) => ({
      id: w.workspace_id,
      label: w.label,
      blocked: panes.some((p) => p.workspace_id === w.workspace_id && p.agent_status === 'blocked'),
    })),
  };
}

let started = false;

/** Watch for as long as the server runs. A label change has no event to subscribe to, hence the interval. */
export function startMainWaker(): void {
  if (started || !mainAvailable()) return;
  started = true;
  const waker = new MainWaker({
    scan: scanHerdr,
    prompt: async (target, text) => {
      await herdrRpc('agent.prompt', { target, text });
    },
    now: () => Date.now(),
  });
  const tick = () => {
    waker.tick().catch((err) => console.warn('[main-wake] scan failed:', err));
  };
  addAgentStatusListener(tick);
  setInterval(tick, SCAN_INTERVAL_MS);
  tick();
}
