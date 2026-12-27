import { Hono } from 'hono';
import { claudeCodeService } from '../services/session-list';
import { backend } from '../services/backend';
import { sendTextToSession } from '../services/session-input';
import { expandHome, shellQuote } from '../utils/shell';
import { z } from 'zod';
import { AGENT_PROVIDER_IDS, DEFAULT_AGENT_PROVIDER, SessionIdSchema, isAgentProvider, type AgentProvider } from '../../../shared/types';
import { CodexConversationService } from '../services/codex-conversation';
import { SessionHistoryService } from '../services/session-history';
import { CodexHistoryService } from '../services/codex-history';
import { GrokHistoryService } from '../services/grok-history';
import { OpenCodeHistoryService } from '../services/opencode-history';
import { PiHistoryService } from '../services/pi-history';
import { HermesHistoryService } from '../services/hermes-history';
import { SakanaHistoryService } from '../services/sakana-history';
import { AntigravityHistoryService } from '../services/antigravity-history';
import type { AgentHistoryProvider } from '../services/agent-providers';
import { conversationPart } from '../services/conversation-part';
import { transcriptPages } from '../services/transcript-pages';
import { forwardToPeer, parsePeerSessionId } from '../services/peer-sessions';
import { resumeBesideMain } from '../services/main-workspace';
import { ResumeOnce } from '../services/resume-once';

const codexConversationService = new CodexConversationService();
export const sessionHistoryService = new SessionHistoryService();

export const agentHistoryProviders: Partial<Record<AgentProvider, AgentHistoryProvider>> = {
  codex: new CodexHistoryService(undefined, codexConversationService),
  grok: new GrokHistoryService(),
  opencode: new OpenCodeHistoryService(),
  pi: new PiHistoryService(),
  hermes: new HermesHistoryService(),
  sakana: new SakanaHistoryService(),
  antigravity: new AntigravityHistoryService(),
};
const resumes = new ResumeOnce<{ workspaceId: string; name: string; alreadyOpen?: true }>(60_000);

export function findWorkspaceRunningConversation<
  T extends { agentSessionId?: string; blocks?: Array<{ agentSessionId?: string }> },
>(sessions: T[], agentSessionId: string): T | undefined {
  return sessions.find(
    (s) => s.agentSessionId === agentSessionId || s.blocks?.some((p) => p.agentSessionId === agentSessionId),
  );
}

function freshSessions() {
  backend.invalidate();
  return backend.listSessions();
}

/**
 * An agent's own conversations, past and present: the history list, search,
 * one conversation's messages, and resuming one into a new session.
 * Mounted at `/api`.
 */
export const conversationRoutes = new Hono();

// GET /projects - The projects that have conversations (fast, no file content reading)
// Merges Claude (~/.claude/projects/*) and every thread agent's buckets
// (Codex rollouts, Grok sessions, ...) by encoded cwd so the same directory
// shows up once.
conversationRoutes.get('/projects', async (c) => {
  const [claudeProjects, ...agentProjects] = await Promise.all([
    sessionHistoryService.getProjects(),
    ...Object.values(agentHistoryProviders).map(p => p.getProjects()),
  ]);
  const byDir = new Map<string, typeof claudeProjects[number]>();
  for (const p of claudeProjects) byDir.set(p.dirName, p);
  for (const p of agentProjects.flat()) {
    const existing = byDir.get(p.dirName);
    if (existing) {
      existing.sessionCount += p.sessionCount;
      if (!existing.latestModified || (p.latestModified && p.latestModified > existing.latestModified)) {
        existing.latestModified = p.latestModified;
      }
    } else {
      byDir.set(p.dirName, p);
    }
  }
  const projects = Array.from(byDir.values()).sort((a, b) => a.projectName.localeCompare(b.projectName));
  return c.json({ projects });
});

// GET /conversations/search/stream - Search conversations across every project, streamed (SSE)
conversationRoutes.get('/conversations/search/stream', async (c) => {
  const query = c.req.query('q') || '';
  const limit = parseInt(c.req.query('limit') || '50', 10);

  // Set up SSE headers
  c.header('Content-Type', 'text/event-stream');
  c.header('Cache-Control', 'no-cache');
  c.header('Connection', 'keep-alive');

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      let yielded = 0;

      try {
        // Emit thread-agent matches up-front (small sets, scanned in one pass).
        const agentMatches = await Promise.all(
          Object.values(agentHistoryProviders).map(p => p.searchSessions(query, limit)),
        );
        for (const session of agentMatches.flat()) {
          if (yielded >= limit) break;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(session)}\n\n`));
          yielded++;
        }
        // Then stream Claude matches incrementally.
        for await (const session of sessionHistoryService.searchSessionsStream(query, limit - yielded)) {
          if (yielded >= limit) break;
          const tagged = { ...session, agent: session.agent ?? 'claude' as const };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(tagged)}\n\n`));
          yielded++;
        }
        // Send done event
        controller.enqueue(encoder.encode('event: done\ndata: {}\n\n'));
      } catch (_error) {
        controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: 'Search failed' })}\n\n`));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
});

// GET /projects/:dirName/conversations - A project's conversations, every agent's merged
conversationRoutes.get('/projects/:dirName/conversations', async (c) => {
  const dirName = c.req.param('dirName');
  const [claudeSessions, ...agentSessions] = await Promise.all([
    sessionHistoryService.getProjectSessions(dirName),
    ...Object.values(agentHistoryProviders).map(p => p.getProjectSessions(dirName)),
  ]);
  const merged = [
    ...claudeSessions.map(s => ({ ...s, agent: s.agent ?? 'claude' as const })),
    ...agentSessions.flat(),
  ].sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime());
  return c.json({ conversations: merged });
});

// GET /conversations/:conversationId - One conversation's messages
// ?last=N returns only the last N messages (for lightweight clients like G2 glasses)
// ?agent=<provider> routes to that thread agent's reader instead of Claude's jsonl
// ?page=1, ?since=<cursor> and ?before=<older>&cursor=<cursor> read a thread
// agent's conversation in parts (`conversationPart`)
conversationRoutes.get('/conversations/:conversationId', async (c) => {
  const sessionId = c.req.param('conversationId');
  // A conversation exists only on the host that holds its transcript. A peer's
  // conversation id is forwarded there as it came, query and all.
  const peerRef = parsePeerSessionId(sessionId);
  if (peerRef) {
    const query = new URL(c.req.url).search;
    return forwardToPeer(peerRef, `/api/conversations/${encodeURIComponent(peerRef.localId)}${query}`);
  }
  const projectDirName = c.req.query('projectDirName');
  const lastQuery = c.req.query('last');
  const last = lastQuery ? parseInt(lastQuery, 10) : undefined;
  const agent = c.req.query('agent');
  const provider = agent && isAgentProvider(agent) ? agentHistoryProviders[agent] : undefined;
  if (provider) {
    const { page, since, before, cursor } = c.req.query();
    if (page || since || before) return c.json(await conversationPart(provider, sessionId, { since, before, cursor }));
    const source = last && last > 0 ? await provider.getTranscript?.(sessionId) : undefined;
    if (last && source) {
      const messages = await transcriptPages.last(source, last).catch(() => []);
      return c.json({ messages });
    }
  }
  const [messages, cwd] = await Promise.all([
    provider
      ? provider.getConversation(sessionId)
      : sessionHistoryService.getConversation(sessionId, projectDirName),
    provider?.getConversationCwd?.(sessionId),
  ]);
  return c.json({ messages: last ? messages.slice(-last) : messages, ...(cwd ? { cwd } : {}) });
});

// POST /conversations/:conversationId/resume - Resume a conversation in a new session
const ResumeHistorySchema = z.object({
  projectPath: z.string(),
  agent: z.enum(AGENT_PROVIDER_IDS).optional(),
});

conversationRoutes.post('/conversations/:conversationId/resume', async (c) => {
  const sessionId = c.req.param('conversationId');
  const body = await c.req.json().catch(() => ({}));
  const parsed = ResumeHistorySchema.safeParse(body);

  if (!parsed.success || !SessionIdSchema.safeParse(sessionId).success) {
    return c.json({ error: 'Invalid request: projectPath required' }, 400);
  }

  const agent: AgentProvider = parsed.data.agent ?? DEFAULT_AGENT_PROVIDER;
  // The provided projectPath can be stale (lost sessions record the pane's
  // cwd, which falls back to the shell dir once the agent exits). The cwd
  // recorded inside the conversation .jsonl is authoritative — `claude -r`
  // only finds conversations from the project directory they belong to.
  const recordedCwd =
    agent === 'claude' ? await claudeCodeService.resolveSessionCwd(sessionId) : null;
  const projectPath = recordedCwd ?? parsed.data.projectPath;

  try {
    // Generate a unique session name based on project
    const projectName = projectPath.split('/').pop() || 'session';
    const listed = await backend.listSessions();

    // The conversation is already live in a workspace: that workspace is what
    // was asked for. Resuming it again would put one conversation in two panes.
    const open = findWorkspaceRunningConversation(listed, sessionId);
    if (open) {
      return c.json({
        success: true,
        sessionId: open.id,
        name: open.name,
        conversationId: sessionId,
        agent,
        alreadyOpen: true,
      });
    }

    const startNew = async (claim: (workspaceId: string) => boolean) => {
      // Read again: the wait for the main may have ended with a new session.
      const taken = await backend.listSessions();
      let sessionName = projectName;
      let counter = 1;
      while (taken.some(s => s.name === sessionName)) {
        sessionName = `${projectName}-${counter++}`;
      }

      const workspaceId = (await backend.createSession(sessionName)).sessionId;

      // Change to project directory and run the agent's resume command
      const command = `cd ${shellQuote(expandHome(projectPath))} && ${backend.agentCommand(agent, sessionId)}`;
      try {
        if (!claim(workspaceId)) throw new Error('another start took over');
        await sendTextToSession(workspaceId, command);
      } catch {
        await backend.closeSession(workspaceId);
        return null;
      }
      return { workspaceId, name: sessionName };
    };

    const { value: started, reused } = await resumes.run(
      `${agent}:${sessionId}`,
      async () => {
        if (agent !== 'claude') return startNew(() => true);
        const result = await resumeBesideMain(sessionId, [expandHome(projectPath)], freshSessions, startNew);
        if ('started' in result) return result.started;
        return { workspaceId: result.open.id, name: result.open.name, alreadyOpen: true };
      },
      // A session that had the conversation open is looked for again every time:
      // Claude Code may have quit in it since.
      async ({ workspaceId, alreadyOpen }) => !alreadyOpen && (await backend.listSessions()).some(s => s.id === workspaceId),
    );
    if (!started) {
      return c.json({ error: 'Failed to start agent session' }, 500);
    }

    // The id, not the label: callers look the new session up by it, and a
    // session's id is its workspace id.
    return c.json({
      success: true,
      sessionId: started.workspaceId,
      name: started.name,
      conversationId: sessionId,
      agent,
      ...(reused || started.alreadyOpen ? { alreadyOpen: true } : {}),
    });
  } catch (_error) {
    return c.json({ error: 'Failed to resume the conversation' }, 500);
  }
});
