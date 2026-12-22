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
import { PromptHistoryService } from '../services/prompt-history';
import { forwardToPeer, parsePeerSessionId } from '../services/peer-sessions';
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
const promptHistoryService = new PromptHistoryService();
const resumes = new ResumeOnce<{ workspaceId: string; name: string }>(60_000);

export function findWorkspaceRunningConversation<
  T extends { agentSessionId?: string; blocks?: Array<{ agentSessionId?: string }> },
>(sessions: T[], agentSessionId: string): T | undefined {
  return sessions.find(
    (s) => s.agentSessionId === agentSessionId || s.blocks?.some((p) => p.agentSessionId === agentSessionId),
  );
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

// GET /conversations/search - Search conversations across every project
conversationRoutes.get('/conversations/search', async (c) => {
  const query = c.req.query('q') || '';
  const limit = parseInt(c.req.query('limit') || '50', 10);
  const [claudeMatches, ...agentMatches] = await Promise.all([
    sessionHistoryService.searchSessions(query, limit),
    ...Object.values(agentHistoryProviders).map(p => p.searchSessions(query, limit)),
  ]);
  const merged = [
    ...claudeMatches.map(s => ({ ...s, agent: s.agent ?? 'claude' as const })),
    ...agentMatches.flat(),
  ].sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime()).slice(0, limit);
  return c.json({ conversations: merged });
});

// GET /conversations/search/stream - The same search, streamed (SSE)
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

// GET /conversations - The most recent conversations across every project
conversationRoutes.get('/conversations', async (c) => {
  const includeMetadata = c.req.query('metadata') === 'true';
  const [claudeHistory, ...agentHistory] = await Promise.all([
    sessionHistoryService.getRecentSessions(30, includeMetadata),
    ...Object.values(agentHistoryProviders).map(p => p.getRecentSessions(30)),
  ]);
  const merged = [
    ...claudeHistory.map(s => ({ ...s, agent: s.agent ?? 'claude' as const })),
    ...agentHistory.flat(),
  ].sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime()).slice(0, 30);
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

// POST /conversations/metadata - Metadata for the conversations named, loaded lazily
const MetadataRequestSchema = z.object({
  conversationIds: z.array(z.string()),
});

conversationRoutes.post('/conversations/metadata', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = MetadataRequestSchema.safeParse(body);

  if (!parsed.success) {
    return c.json({ error: 'Invalid request: conversationIds array required' }, 400);
  }

  const metadata = await sessionHistoryService.getSessionsMetadata(parsed.data.conversationIds);
  return c.json({ metadata });
});

// GET /prompts/search - Search prompt history
conversationRoutes.get('/prompts/search', async (c) => {
  const query = c.req.query('q') || '';
  const limit = parseInt(c.req.query('limit') || '20', 10);

  if (!query.trim()) {
    // Return recent prompts if no query
    const prompts = await promptHistoryService.getRecentPrompts(limit);
    return c.json({ prompts });
  }

  const prompts = await promptHistoryService.searchPrompts(query, limit);
  return c.json({ prompts });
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

    const { value: started, reused } = await resumes.run(
      `${agent}:${sessionId}`,
      async () => {
        let sessionName = projectName;
        let counter = 1;
        while (listed.some(s => s.name === sessionName)) {
          sessionName = `${projectName}-${counter++}`;
        }

        const workspaceId = (await backend.createSession(sessionName)).sessionId;

        // Change to project directory and run the agent's resume command
        const command = `cd ${shellQuote(expandHome(projectPath))} && ${backend.agentCommand(agent, sessionId)}`;
        try {
          await sendTextToSession(workspaceId, command);
        } catch {
          await backend.closeSession(workspaceId);
          return null;
        }
        return { workspaceId, name: sessionName };
      },
      async ({ workspaceId }) => (await backend.listSessions()).some(s => s.id === workspaceId),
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
      ...(reused ? { alreadyOpen: true } : {}),
    });
  } catch (_error) {
    return c.json({ error: 'Failed to resume the conversation' }, 500);
  }
});
