import { Hono } from 'hono';
import { blocks, promptBlock } from './blocks';
import { backend } from '../services/backend';
import { rexBackend } from '../services/backend/rex';
import { buildSessionsList, isSessionUnseen, programIndicatorOf, sessionIndicatorOf, sessionStateOf } from '../services/session-list';
import { mainWorkspaceIdIn, resumeBesideMain } from '../services/main-workspace';
import { sendTextToSession } from '../services/session-input';
import { expandHome } from '../utils/shell';
import { stat } from 'node:fs/promises';
import { z } from 'zod';
import { AGENT_PROVIDER_IDS, CreateSessionSchema, DEFAULT_AGENT_PROVIDER, PLAIN_SHELL, PaneIdSchema, SessionIdSchema, type AgentLaunchReport, type AgentProvider } from '../../../shared/types';
import { findSessionByAddress } from '../services/session-address';
import { setSessionTheme, setSessionSttPrompt, setSessionSttGlossary, addSessionSttTerms, removeLastKnownSession } from '../services/session-metadata';
import { localStt } from '../services/local-stt';
import { termsWithoutReading } from '../services/local-stt/keywords';
import { sessionPromptTerms } from '../../../shared/stt-vocabulary';
import { STT_PROMPT_MAX_CHARS, seedWorkspaceVocabulary } from '../services/stt-prompt';
import { getIndicatorOverride } from '../services/indicator-override';
import { pushSessionsNow } from './mux/sessions-push';
import { forwardToPeer, parsePeerSessionId, peerSessionPath, sessionsWithPeers } from '../services/peer-sessions';

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export const sessions = new Hono();

// A peer's session (`peer:<peerId>:<id>`, the glasses' merged list) is served
// by the machine that owns it: the request goes there as it came, under the
// peer's own id.
sessions.use('/:id/*', async (c, next) => {
  const id = c.req.param('id');
  const peerRef = parsePeerSessionId(id);
  if (!peerRef) return next();
  // Whatever follows the id, under whatever prefix this router is mounted at.
  const segments = new URL(c.req.url).pathname.split('/');
  const at = segments.findIndex((seg) => decodeURIComponent(seg) === id);
  const rest = segments.slice(at + 1).join('/');
  const method = c.req.method;
  return forwardToPeer(peerRef, `${peerSessionPath(peerRef, `/${rest}`)}${new URL(c.req.url).search}`, {
    method,
    headers: { 'Content-Type': c.req.header('Content-Type') ?? 'application/json' },
    body: method === 'GET' || method === 'HEAD' ? undefined : await c.req.text(),
  });
});

const ResumeSessionSchema = z.object({
  ccSessionId: SessionIdSchema.optional(),
  sessionId: SessionIdSchema.optional(),
  agent: z.enum(AGENT_PROVIDER_IDS).optional(),
});

// GET /sessions - List all sessions (debug/fallback only, frontend uses WS push)
sessions.get('/', async (c) => {
  const sessionsList = await buildSessionsList();
  // The glasses learn the list from here and from the WebSocket push and from
  // nowhere else, so the peers' sessions are merged in by default (see
  // services/peer-sessions.ts). `?local=1` is the promise to answer with this
  // server's own sessions only, which is what the peers' fanout asks for: a
  // merged answer would hand a peer its own sessions back.
  if (c.req.query('local') === '1') {
    return c.json({ sessions: sessionsList });
  }
  return c.json({ sessions: await sessionsWithPeers(sessionsList) });
});

// POST /sessions - Create a new session
sessions.post('/', async (c) => {
  pushSessionsNow();
  const body = await c.req.json().catch(() => ({}));
  const parsed = CreateSessionSchema.safeParse(body);
  // A body that does not validate is refused, not defaulted. Falling back
  // field by field dropped the name, the directory and the agent together,
  // and answered 201 with a bare shell under `session-N`: the caller had no
  // way to tell, and its next prompt ran as a shell command.
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  }
  const { workingDir, initialPrompt, wait } = parsed.data;
  const agent = parsed.data.agent === PLAIN_SHELL ? undefined : parsed.data.agent;

  const listed = await backend.listSessions();
  // The label is free text and need not be unique: a session is addressed by
  // its id, and two sessions may share a label.
  const name = parsed.data.name ?? `session-${listed.length + 1}`;

  const cwd = workingDir ? expandHome(workingDir) : undefined;
  if (cwd && !(await isDirectory(cwd))) {
    return c.json({ error: 'working_dir_not_found', workingDir }, 400);
  }

  let created: { sessionId: string; rootPaneId?: string };
  try {
    created = await backend.createSession(name, cwd, cwd && agent ? backend.agentCommand(agent) : undefined);
  } catch (_error) {
    return c.json({ error: 'Failed to create session' }, 500);
  }
  const instanceId = created.sessionId;

  // A new workspace takes a copy of the glossary and stops sharing: from
  // here its vocabulary is one list it owns, and terms it will never say
  // can be deleted. Best-effort - a workspace with no vocabulary of its own
  // falls back to the shared glossary, so failing here costs nothing.
  await seedWorkspaceVocabulary(instanceId).catch(() => {});

  // The workspace exists from here on, so an agent that fails to come up is
  // reported in the 201 rather than as an error: the caller has a workspace
  // either way and needs its id.
  const launch: AgentLaunchReport = {};

  // A plain shell never reports a state, so there is nothing for `wait` to
  // wait for: it is answered at once, with no `agentReady`.
  if (cwd && agent && created.rootPaneId) {
    const blockId = created.rootPaneId;
    const readyThenPrompt = async () => {
      const result = await rexBackend.waitForAgent(instanceId, blockId);
      if (!result.ready || !initialPrompt || result.blocked) return { result, promptSent: false };
      return { result, promptSent: (await backend.prompt(instanceId, blockId, initialPrompt)) === 'ok' };
    };
    if (wait) {
      const { result, promptSent } = await readyThenPrompt();
      launch.agentReady = result.ready;
      if (!result.ready) launch.agentError = { code: 'timeout', message: 'the agent did not report a state in time' };
      else if (initialPrompt && result.blocked) launch.agentError = { code: 'blocked', message: 'the agent is asking a question first, so the initial prompt was not sent' };
      if (initialPrompt) launch.promptSent = promptSent;
    } else if (initialPrompt) {
      readyThenPrompt().catch((err) => console.warn(`[sessions] initial prompt delivery failed for ${instanceId}:`, err));
    }
  }

  // The id is the session's id, the same value the list answers with.
  // Handing back the label instead leaves the caller holding an id that
  // matches nothing in `GET /sessions`, and the frontend persists it into
  // the pane tree — so the desktop comes back from a reload with a session
  // it cannot resolve.
  return c.json({
    id: instanceId,
    name,
    instanceId,
    createdAt: new Date().toISOString(),
    lastAccessedAt: new Date().toISOString(),
    state: 'idle',
    agent,
    ...launch,
  }, 201);
});

// GET /sessions/:id - Get a specific session
sessions.get('/:id', async (c) => {
  const id = c.req.param('id');
  const listed = await backend.listSessions();
  // By id, then by name - the same two ways every other route accepts, and
  // for the same reason: a name is what a person types and what an
  // older client still holds. An ambiguous name resolves to nothing rather
  // than to whichever workspace happens to sort first.
  const { session, ambiguous } = findSessionByAddress(listed, id);

  if (!session) {
    return c.json({ error: ambiguous ? 'Ambiguous session name' : 'Session not found' }, 404);
  }

  const agentSessionId = session.agentSessionId;
  const indicatorState = programIndicatorOf(session) ?? sessionIndicatorOf(
    session.agent ?? session.currentCommand,
    session.agentStatus,
    agentSessionId ? (getIndicatorOverride(agentSessionId)?.state ?? null) : null,
  );

  return c.json({
    id: session.id,
    name: session.name,
    createdAt: session.createdAt,
    lastAccessedAt: session.createdAt,
    state: sessionStateOf(indicatorState),
    indicatorState,
    unseen: isSessionUnseen(session),
    currentCommand: session.currentCommand,
    agent: session.agent,
    currentPath: session.currentPath,
  });
});

// DELETE /sessions/:id - Delete (kill) a session
sessions.delete('/:id', async (c) => {
  pushSessionsNow();
  const id = c.req.param('id');

  const exists = await backend.sessionExists(id);
  if (!exists) {
    // Already lost — purge from last-known so it disappears from the list.
    await removeLastKnownSession(id).catch(() => {});
    return c.json({ success: true });
  }

  try {
    await backend.closeSession(id);
    // Keep the entry in last-known so the session shows up as "Lost" and can
    // be resumed via the Resume button without going to the history tab.
    // To purge entirely, delete the Lost session again.
    return c.json({ success: true });
  } catch (_error) {
    return c.json({ error: 'Failed to delete session' }, 500);
  }
});

// POST /sessions/:id/resume - Resume an agent session in an existing session
sessions.post('/:id/resume', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const parsed = ResumeSessionSchema.safeParse(body);

  const listed = await backend.listSessions();
  const { session, ambiguous } = findSessionByAddress(listed, id);
  if (!session) {
    return c.json({ error: ambiguous ? 'Ambiguous session name' : 'Session not found' }, 404);
  }

  try {
    const sessionId = parsed.success ? (parsed.data.sessionId ?? parsed.data.ccSessionId) : undefined;
    const requestedAgent = parsed.success ? parsed.data.agent : undefined;
    const agent: AgentProvider = requestedAgent ?? session.agent ?? DEFAULT_AGENT_PROVIDER;
    const command = backend.agentCommand(agent, sessionId);

    const send = async (claim: (sessionId: string, blockId?: string) => boolean) => {
      if (!claim(session.id, session.blocks?.find((b) => b.isActive)?.blockId)) throw new Error('another start took over');
      await sendTextToSession(id, command);
    };
    if (agent === 'claude' && sessionId) {
      const paths = [session.currentPath, ...(session.blocks ?? []).map((b) => b.path)];
      const list = () => {
        backend.invalidate();
        return backend.listSessions();
      };
      const result = await resumeBesideMain(sessionId, paths, list, send);
      if ('open' in result) return c.json({ success: true, command, sessionId: result.open.id, alreadyOpen: true });
    } else {
      await send(() => true);
    }

    return c.json({ success: true, command });
  } catch (_error) {
    return c.json({ error: 'Failed to resume session' }, 500);
  }
});

// PATCH /sessions/:id - Rename, recolour or reorder a session.
// The name and the order live in the backend (the session's label and its
// place in the list), not in an hrdle-side store. The label is *not* the
// session id, so a rename changes what it is called and nothing about how it
// is reached.
const PatchSessionSchema = z
  .object({
    title: z.string().max(100).optional(),
    theme: z.enum(['red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink']).nullable().optional(),
    index: z.number().int().min(0).optional(),
  })
  .refine((b) => b.title !== undefined || b.theme !== undefined || b.index !== undefined, 'nothing to change');

sessions.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const parsed = PatchSessionSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' }, 400);
  }
  const { theme, index } = parsed.data;
  const title = parsed.data.title?.trim();
  if (parsed.data.title !== undefined && !title) {
    return c.json({ error: 'Title must not be empty' }, 400);
  }

  const exists = await backend.sessionExists(id);
  if (!exists) {
    return c.json({ error: 'Session not found' }, 404);
  }

  try {
    if (theme !== undefined) await setSessionTheme(id, theme);
    if (title) await backend.renameSession(id, title);
    if (index !== undefined) {
      // The main stays first: it does not move, and nothing moves above it.
      const mainId = await mainWorkspaceIdIn(await backend.listSessions());
      if (!(mainId && id === mainId)) {
        const moved = await backend.moveSession(id, mainId ? Math.max(index, 1) : index);
        if (!moved) return c.json({ error: 'Session not found' }, 404);
      }
    }
    if (title || index !== undefined) pushSessionsNow();
    return c.json({ success: true, ...(title ? { title } : {}), ...(theme !== undefined ? { theme } : {}) });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : 'Failed to update session' }, 500);
  }
});

// PUT /sessions/:id/stt-prompt - Words this session's speech is made of.
//
// Kept short deliberately: Whisper's prompt is capped at 224 tokens and this
// group leads the composition, so a long one would push out the glossary it is
// meant to sit in front of. 100 rather than the 200 it started at, because the
// composition now hard-limits the contributed groups to half its budget
// and a field that accepts twice what can be used is a field that silently
// drops the rest.
// The cap is the whole prompt line, not half of it: a workspace that has
// declined the glossary has the whole budget, and a stored value cut shorter
// than what composition would take is a second, invisible limit.
const UpdateSttPromptSchema = z.object({
  sttPrompt: z.string().max(STT_PROMPT_MAX_CHARS).nullable().optional(),
  /** Add to what is there instead of replacing it. */
  add: z.string().max(STT_PROMPT_MAX_CHARS).optional(),
  glossary: z.boolean().optional(),
});

sessions.put('/:id/stt-prompt', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const parsed = UpdateSttPromptSchema.safeParse(body);

  if (!parsed.success) {
    return c.json({ error: 'Invalid STT prompt' }, 400);
  }

  const exists = await backend.sessionExists(id);
  if (!exists) {
    return c.json({ error: 'Session not found' }, 404);
  }

  try {
    if (parsed.data.sttPrompt !== undefined) {
      await setSessionSttPrompt(id, parsed.data.sttPrompt);
    }
    if (parsed.data.glossary !== undefined) {
      await setSessionSttGlossary(id, parsed.data.glossary);
    }
    if (parsed.data.add !== undefined) {
      const result = await addSessionSttTerms(
        id,
        sessionPromptTerms(parsed.data.add),
        STT_PROMPT_MAX_CHARS,
      );
      if (!result.ok) {
        return c.json(
          { error: 'too_long', wouldBe: result.wouldBe, max: STT_PROMPT_MAX_CHARS, sttPrompt: result.stored },
          400,
        );
      }
      const needsReading = (await localStt.install.installed()) ? termsWithoutReading(result.added) : [];
      return c.json({
        success: true,
        sttPrompt: result.stored,
        added: result.added,
        duplicate: result.duplicate,
        needsReading,
      });
    }
    return c.json({ success: true, sttPrompt: parsed.data.sttPrompt });
  } catch (_error) {
    return c.json({ error: 'Failed to update STT prompt' }, 500);
  }
});

sessions.route('/', blocks);

// POST /sessions/:id/prompt - Submit a prompt to the session's agent:
// `blockId` when given (the glasses answer the block that asked, which in a
// session of several blocks is not necessarily the focused one), else the
// focused agent block, else the first one.
sessions.post('/:id/prompt', async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => ({}))) as { blockId?: unknown };
  let blockId = body.blockId;
  if (blockId !== undefined && !PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  if (blockId === undefined) {
    const { session } = findSessionByAddress(await backend.listSessions(), id);
    const agentBlocks = (session?.blocks ?? []).filter((p) => p.agent);
    blockId = (agentBlocks.find((p) => p.isActive) ?? agentBlocks[0])?.blockId;
    if (!session) return c.json({ error: 'Session not found' }, 404);
    if (!blockId) return c.json({ error: 'No agent is running in this session' }, 409);
  }
  return promptBlock(c, id, blockId as string, body);
});
