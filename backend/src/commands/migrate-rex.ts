import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { AGENT_PROVIDER_IDS, type AgentProvider } from '../../../shared/types';
import { rexBackend } from '../services/backend/rex';
import { herdrIsRunning, herdrStopCommand } from './herdr-paths';
import { rexClient } from '../services/rex/rex-client';
import { copySessionMetadata } from '../services/session-metadata';

/**
 * Moving from herdr to Rex: every workspace in herdr's own saved state
 * (`session.json`, what herdr restores from) is made again as a Rex session -
 * label, order, tabs, splits, each pane's directory - and each agent is
 * started again on its own conversation. The session's theme and speech
 * vocabulary go with it to the new id.
 *
 * Delete this file, its CLI verb and `copySessionMetadata` a month after the
 * release that switches to Rex.
 */

type HerdrLayout = { Pane: number } | { Split: { direction: string; ratio?: number; first: HerdrLayout; second: HerdrLayout } };

interface HerdrSavedPane {
  cwd?: string;
  label?: string;
  managed_agent_kind?: string | null;
  agent_session?: { agent?: string; kind?: string; value?: string } | null;
}

interface HerdrSavedWorkspace {
  id: string;
  custom_name?: string | null;
  identity_cwd?: string;
  active_tab?: number;
  tabs: Array<{ custom_name?: string | null; layout: HerdrLayout; panes: Record<string, HerdrSavedPane>; focused?: number }>;
}

export interface PlannedPane {
  cwd?: string;
  agent?: AgentProvider;
  agentSessionId?: string;
  command?: string;
}

export type RexLayout =
  | { block: { flavor: string; label?: string; options?: Record<string, unknown> } }
  | { split: { direction: 'horizontal' | 'vertical'; ratio: number; before: RexLayout; after: RexLayout } };

export interface PlannedWorkspace {
  herdrId: string;
  label: string;
  activeTab: number;
  windows: Array<{ label?: string; layout: RexLayout; panes: PlannedPane[] }>;
}

const SHELL = 'com.superlogical.terminal.shell';

function isAgent(name: string | null | undefined): name is AgentProvider {
  return !!name && (AGENT_PROVIDER_IDS as readonly string[]).includes(name);
}

export function planPane(p: HerdrSavedPane): PlannedPane {
  const named = p.agent_session?.agent ?? p.managed_agent_kind ?? undefined;
  const agent = isAgent(named) ? named : undefined;
  const id = p.agent_session?.value;
  if (!agent) return { cwd: p.cwd };
  // Without its id an agent is started fresh rather than not at all: the pane
  // held one, and a shell where an agent was is the surprise.
  return { cwd: p.cwd, agent, agentSessionId: id, command: rexBackend.agentCommand(agent, id) };
}

function planLayout(node: HerdrLayout, panes: Record<string, HerdrSavedPane>, out: PlannedPane[]): RexLayout {
  if ('Pane' in node) {
    const saved = panes[String(node.Pane)] ?? {};
    const pane = planPane(saved);
    out.push(pane);
    const options: Record<string, unknown> = {};
    if (pane.cwd) options.cwd = pane.cwd;
    if (pane.command) options.initial_input = `${pane.command}\r`;
    return { block: { flavor: SHELL, ...(saved.label ? { label: saved.label } : {}), ...(Object.keys(options).length ? { options } : {}) } };
  }
  const s = node.Split;
  // herdr's Horizontal lays its two sides out left to right, as Rex's does.
  return {
    split: {
      direction: s.direction.toLowerCase() === 'vertical' ? 'vertical' : 'horizontal',
      ratio: s.ratio ?? 0.5,
      before: planLayout(s.first, panes, out),
      after: planLayout(s.second, panes, out),
    },
  };
}

export function planMigration(saved: { workspaces?: HerdrSavedWorkspace[] }): PlannedWorkspace[] {
  return (saved.workspaces ?? []).map((ws) => ({
    herdrId: ws.id,
    label: ws.custom_name || path.basename(ws.identity_cwd ?? '') || ws.id,
    activeTab: ws.active_tab ?? 0,
    windows: ws.tabs.map((tab) => {
      const panes: PlannedPane[] = [];
      const layout = planLayout(tab.layout, tab.panes, panes);
      return { ...(tab.custom_name ? { label: tab.custom_name } : {}), layout, panes };
    }),
  }));
}

function describe(ws: PlannedWorkspace): string {
  const lines = [`  ${ws.label}`];
  ws.windows.forEach((w, i) => {
    for (const p of w.panes) {
      const what = p.agent ? `${p.agent}${p.agentSessionId ? ` (resume ${p.agentSessionId})` : ' (new conversation)'}` : 'shell';
      lines.push(`    ${ws.windows.length > 1 ? `tab ${i + 1}${w.label ? ` ${w.label}` : ''}: ` : ''}${what}  ${p.cwd ?? ''}`);
    }
  });
  return lines.join('\n');
}

/** What Rex already holds: its session labels, and the conversations open in its blocks. */
export interface RexHoldings {
  labels: Set<string>;
  conversations: Set<string>;
}

/**
 * A herdr workspace is already on Rex when a session has its label, or when
 * any of its agents' conversations is open in a block - a session is often
 * renamed after it moved, and its label then says nothing.
 */
export function isOnRex(ws: PlannedWorkspace, rex: RexHoldings): boolean {
  if (rex.labels.has(ws.label)) return true;
  return ws.windows.some((w) => w.panes.some((p) => !!p.agentSessionId && rex.conversations.has(p.agentSessionId)));
}

async function rexHoldings(): Promise<RexHoldings> {
  const sessions = await rexBackend.listSessions();
  return {
    labels: new Set(sessions.map((s) => s.name)),
    conversations: new Set(
      sessions.flatMap((s) => (s.blocks ?? []).map((b) => b.agentSessionId).filter((id): id is string => !!id)),
    ),
  };
}

/**
 * The labels of herdr's saved workspaces that are not on Rex yet, which is
 * what migrate-rex would make. Empty when herdr left nothing behind.
 */
export async function herdrWorkspacesNotOnRex(
  from = path.join(homedir(), '.config', 'herdr', 'session.json'),
  holdings: () => Promise<RexHoldings> = rexHoldings,
): Promise<string[]> {
  let saved: { workspaces?: HerdrSavedWorkspace[] };
  try {
    saved = JSON.parse(await readFile(from, 'utf8'));
  } catch {
    return [];
  }
  const rex = await holdings();
  return planMigration(saved)
    .filter((ws) => !isOnRex(ws, rex))
    .map((ws) => ws.label);
}

export async function runMigrateRex(opts: { apply: boolean; from?: string }): Promise<void> {
  const from = opts.from ?? path.join(homedir(), '.config', 'herdr', 'session.json');
  const saved = JSON.parse(await readFile(from, 'utf8'));
  const plan = planMigration(saved);
  console.log(`${plan.length} workspaces in ${from}:`);
  for (const ws of plan) console.log(describe(ws));

  if (!opts.apply) {
    console.log('\nNothing was changed. Run again with --apply to create them on Rex.');
    return;
  }
  // An agent resumed here while herdr still runs it would be two processes
  // writing one conversation.
  if (!opts.from && (await herdrIsRunning())) {
    console.error(`\nerror: the herdr server is still running. Stop it first, so no conversation is open twice:\n  ${herdrStopCommand()}`);
    process.exit(1);
  }

  const rex = await rexHoldings();
  for (const ws of plan) {
    if (isOnRex(ws, rex)) {
      console.log(`skip: ${ws.label} (already on Rex: a session has this name or one of its conversations)`);
      continue;
    }
    const res = await rexClient.call<{ session_id: string; initial_windows?: Array<{ window_id: string }> }>('session.create', {
      label: ws.label,
      initial_windows: ws.windows.map((w) => ({ ...(w.label ? { window_label: w.label } : {}), layout: w.layout })),
    });
    // Rex makes the last window active; herdr remembered which one was.
    const active = res.initial_windows?.[ws.activeTab]?.window_id;
    if (active) await rexClient.call('session.focus_window', { session_id: res.session_id, window_id: active }).catch(() => undefined);
    await copySessionMetadata(ws.herdrId, res.session_id);
    console.log(`done: ${ws.label} -> ${res.session_id}`);
  }
  rexClient.close();
}
