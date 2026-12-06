import {
  getPane,
  herdrRpc,
  readPane,
  readPaneText,
  sendPaneKeys,
  toHerdrPaneId,
} from '../herdr-client';
import { HerdrService } from '../herdr';
import { addAgentStatusListener } from '../herdr-agent-status';
import type { AgentPane, TerminalBackend } from './types';
import { AGENT_PROVIDERS, agentResumeCommand } from '../../../../shared/types';

/** The one herdr service everything shares (its caches are per instance). */
export const herdrService = new HerdrService();

export const herdrBackend: TerminalBackend = {
  kind: 'herdr',

  async ping() {
    try {
      return await herdrRpc<{ version?: string; protocol?: number }>('ping', {});
    } catch {
      return null;
    }
  },

  paneRef: (sessionId, paneId) => herdrService.herdrPaneOf(sessionId, paneId),

  paneRefIn: (backendSessionId, paneId) => toHerdrPaneId(backendSessionId, paneId),

  read(ref, source, options = {}) {
    if (options.ansi) return readPane(ref, source, options.lines);
    // Plain text has no unwrapped variant; herdr rejects the source.
    return readPaneText(ref, source === 'recent_unwrapped' ? 'recent' : source, options.lines);
  },

  sendKeys: (ref, keys) => sendPaneKeys(ref, keys),

  async paneDetails(ref) {
    const pane = await getPane(ref);
    return pane ? { cwd: pane.cwd } : null;
  },

  async agentPanes() {
    const res = await herdrRpc<{
      agents?: Array<{ pane_id?: string; agent?: string; agent_status?: string }>;
    }>('agent.list', {});
    const panes: AgentPane[] = [];
    for (const a of res.agents ?? []) {
      if (a.pane_id) panes.push({ ref: a.pane_id, agent: a.agent, status: a.agent_status });
    }
    return panes;
  },

  listSessions: () => herdrService.listWorkspaces(),
  invalidate: () => herdrService.invalidateCache(),
  sessionExists: (id) => herdrService.workspaceExists(id),
  addressStatus: (id) => herdrService.addressStatus(id),
  agentCommand: (agent, sessionId) => (sessionId ? agentResumeCommand(agent, sessionId) : AGENT_PROVIDERS[agent].command),
  async createSession(name, cwd) {
    const { workspaceId, rootPaneId } = await herdrService.createWorkspaceWithRoot(name, cwd);
    return { sessionId: workspaceId, rootPaneId };
  },
  renameSession: (id, name) => herdrService.renameWorkspace(id, name),
  moveSession: (id, index) => herdrService.moveWorkspace(id, index),
  closeSession: (id) => herdrService.killWorkspace(id),
  prompt: (id, paneId, text, images) => herdrService.promptPane(id, paneId, text, images),
  pressKeys: (id, paneId, keys) => herdrService.pressPaneKeys(id, paneId, keys),
  onPanesChanged: (listener) => addAgentStatusListener(listener),
};
