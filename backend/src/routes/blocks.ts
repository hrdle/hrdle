import { type Context, Hono } from 'hono';
import { refreshClaudeBackground } from '../services/session-list';
import { withControlSession } from '../services/session-input';
import { type ClaudeMode, cycleToMode, type ModeIo, parseClaudeMode } from '../services/claude-mode';
import { isAgentBlocked } from '../services/backend/types';
import { backend } from '../services/backend';
import { parseClaudeProgress } from '../services/claude-progress';
import { parseCodexProgress } from '../services/codex-progress';
import { parseClaudeSuggestion } from '../services/claude-suggestion';
import { panelOffersStop, parseClaudePanel } from '../services/claude-panel';
import { parseCodexPanel } from '../services/codex-panel';
import { listSlashCommands } from '../services/slash-commands';
import { hermesSlashCommands } from '../services/hermes-commands';
import { codexSlashCommands } from '../services/codex-commands';
import { sakanaSlashCommands } from '../services/sakana-commands';
import { antigravitySlashCommands } from '../services/antigravity-commands';
import { parseAntigravityMode, parseAntigravityPanel, parseAntigravityProgress } from '../services/antigravity-screen';
import { parseSakanaMode, parseSakanaPanel, parseSakanaProgress, type SakanaMode } from '../services/sakana-screen';
import { z } from 'zod';
import { BlockMoveTargetSchema, type MoveErrorCode, PaneIdSchema, TabIdSchema, WindowMoveTargetSchema } from '../../../shared/types';
import { blockMoves, MoveError } from '../services/block-moves';
import { findSessionByAddress } from '../services/session-address';
import { captureViewport, type ControlSession } from '../services/control-session';
import { pushSessionsNow } from './mux/sessions-push';
import { detectPaneState, stripAnsi, type DetectedPaneState } from '../services/pane-state';
import { executeAnswer, planAnswer, publicRead, readStructuredQuestion, SETTLE_MS, type PaneSnapshot } from '../services/pane-question';
import { explainMismatch, rememberServedQuestion } from '../services/question-mismatch';

/**
 * Capture a pane viewport for peer-dialog tooling (hrdle send --wait, peek).
 * Returns the trailing `lines` rows (0 = all), with both ANSI-preserved and
 * stripped variants plus a heuristic `detectedState`.
 */
async function captureViewportSnapshot(
  cs: ControlSession,
  blockId: string,
  lines: number,
): Promise<{
  blockId: string;
  cols: number;
  rows: number;
  totalLines: number;
  lines: string[];
  text: string;
  cursor: { x: number; y: number; visible: boolean };
  detectedState: DetectedPaneState;
} | null> {
  const vp = await captureViewport(cs, blockId, 0);
  if (!vp) return null;
  const slice = lines > 0 ? vp.lines.slice(-lines) : vp.lines;
  const stripped = slice.map(stripAnsi);
  return {
    blockId: vp.blockId,
    cols: vp.cols,
    rows: vp.rows,
    totalLines: vp.lines.length,
    lines: slice,
    text: stripped.join('\n'),
    cursor: vp.cursor,
    detectedState: detectPaneState(vp.lines),
  };
}

export const blocks = new Hono();

// =============================================================================
// Block and window operations
// =============================================================================

const BlockPatchSchema = z.object({
  focused: z.literal(true),
});

const BlockSplitSchema = z.object({
  direction: z.enum(['h', 'v']),
});

const WindowPatchSchema = z.object({
  active: z.literal(true),
});

const BlockInputSchema = z.object({
  data: z.string(),
  encoding: z.enum(['utf-8', 'base64']).optional().default('utf-8'),
  // peer-dialog helpers: if `wait` is true the response includes a viewport
  // snapshot captured `waitMs` after the input is delivered. `lines` is how
  // many trailing rows to return (0 = all). Defaults match the CLI defaults.
  wait: z.boolean().optional().default(false),
  waitMs: z.number().int().min(0).max(10000).optional().default(800),
  lines: z.number().int().min(0).max(500).optional().default(20),
});

// PATCH /sessions/:id/blocks/:blockId - Focus a block ({ focused: true })
blocks.patch('/:id/blocks/:blockId', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  const parsed = BlockPatchSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!PaneIdSchema.safeParse(blockId).success || !parsed.success) {
    return c.json({ error: 'Invalid request' }, 400);
  }

  const exists = await backend.sessionExists(id);
  if (!exists) {
    return c.json({ error: 'Session not found' }, 404);
  }

  try {
    await withControlSession(id, (cs) => cs.selectPane(blockId));
    backend.invalidate();
    pushSessionsNow();
    return c.json({ success: true });
  } catch (_error) {
    return c.json({ error: 'Failed to focus block' }, 500);
  }
});

// DELETE /sessions/:id/blocks/:blockId - Close a block
blocks.delete('/:id/blocks/:blockId', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }

  const exists = await backend.sessionExists(id);
  if (!exists) {
    return c.json({ error: 'Session not found' }, 404);
  }

  try {
    // rejects the last block itself
    await withControlSession(id, (cs) => cs.closePane(blockId));
    backend.invalidate();
    pushSessionsNow();
    return c.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to close block';
    const status = message.includes('last pane') ? 409 : 500;
    return c.json({ error: message }, status);
  }
});

// POST /sessions/:id/blocks/:blockId/split - Split a block
blocks.post('/:id/blocks/:blockId/split', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  const parsed = BlockSplitSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!PaneIdSchema.safeParse(blockId).success || !parsed.success) {
    return c.json({ error: 'Invalid request' }, 400);
  }

  const exists = await backend.sessionExists(id);
  if (!exists) {
    return c.json({ error: 'Session not found' }, 404);
  }

  try {
    await withControlSession(id, (cs) => cs.splitPane(blockId, parsed.data.direction));
    backend.invalidate();
    pushSessionsNow();
    return c.json({ success: true }, 201);
  } catch (_error) {
    return c.json({ error: 'Failed to split block' }, 500);
  }
});

const MOVE_STATUS: Record<MoveErrorCode, 404 | 409 | 410 | 500> = {
  main: 409,
  same_place: 409,
  block_gone: 404,
  destination_gone: 404,
  expired: 410,
  superseded: 409,
  failed: 500,
};

async function answerMove(c: Context, move: () => Promise<unknown>): Promise<Response> {
  try {
    return c.json((await move()) as Record<string, unknown>);
  } catch (error) {
    if (!(error instanceof MoveError)) throw error;
    return c.json({ error: error.message, code: error.code }, MOVE_STATUS[error.code]);
  }
}

// POST /sessions/:id/blocks/:blockId/move - Move a block, its program still
// running ({ to: BlockMoveTarget })
blocks.post('/:id/blocks/:blockId/move', async (c) => {
  const { id, blockId } = c.req.param();
  const parsed = z.object({ to: BlockMoveTargetSchema }).safeParse(await c.req.json().catch(() => ({})));
  if (!PaneIdSchema.safeParse(blockId).success || !parsed.success) {
    return c.json({ error: parsed.error?.issues[0]?.message ?? 'Invalid request' }, 400);
  }
  return answerMove(c, () => blockMoves.moveBlock(id, blockId, parsed.data.to));
});

// POST /sessions/:id/windows/:windowId/move - Move a window and its blocks
// ({ to: WindowMoveTarget })
blocks.post('/:id/windows/:windowId/move', async (c) => {
  const { id, windowId } = c.req.param();
  const parsed = z.object({ to: WindowMoveTargetSchema }).safeParse(await c.req.json().catch(() => ({})));
  if (!TabIdSchema.safeParse(windowId).success || !parsed.success) {
    return c.json({ error: parsed.error?.issues[0]?.message ?? 'Invalid request' }, 400);
  }
  return answerMove(c, () => blockMoves.moveWindow(id, windowId, parsed.data.to));
});

// POST /sessions/:id/moves/:moveId/undo - Take a move back
blocks.post('/:id/moves/:moveId/undo', (c) => answerMove(c, () => blockMoves.undo(c.req.param('moveId'))));

// POST /sessions/:id/windows - Create a window and switch to it
blocks.post('/:id/windows', async (c) => {
  const id = c.req.param('id');
  const exists = await backend.sessionExists(id);
  if (!exists) {
    return c.json({ error: 'Session not found' }, 404);
  }
  try {
    await withControlSession(id, (cs) => cs.createTab());
    backend.invalidate();
    pushSessionsNow();
    return c.json({ success: true }, 201);
  } catch (_error) {
    return c.json({ error: 'Failed to create window' }, 500);
  }
});

// PATCH /sessions/:id/windows/:windowId - Switch to a window ({ active: true })
blocks.patch('/:id/windows/:windowId', async (c) => {
  const id = c.req.param('id');
  const windowId = c.req.param('windowId');
  const parsed = WindowPatchSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!TabIdSchema.safeParse(windowId).success || !parsed.success) {
    return c.json({ error: 'Invalid request' }, 400);
  }
  const exists = await backend.sessionExists(id);
  if (!exists) {
    return c.json({ error: 'Session not found' }, 404);
  }
  try {
    await withControlSession(id, (cs) => cs.selectTab(windowId));
    backend.invalidate();
    pushSessionsNow();
    return c.json({ success: true });
  } catch (_error) {
    return c.json({ error: 'Failed to switch window' }, 500);
  }
});

// DELETE /sessions/:id/windows/:windowId - Close a window and its blocks
blocks.delete('/:id/windows/:windowId', async (c) => {
  const id = c.req.param('id');
  const windowId = c.req.param('windowId');
  if (!TabIdSchema.safeParse(windowId).success) {
    return c.json({ error: 'Invalid window ID' }, 400);
  }
  const exists = await backend.sessionExists(id);
  if (!exists) {
    return c.json({ error: 'Session not found' }, 404);
  }
  try {
    await withControlSession(id, (cs) => cs.closeTab(windowId));
    backend.invalidate();
    pushSessionsNow();
    return c.json({ success: true });
  } catch (_error) {
    return c.json({ error: 'Failed to close window' }, 500);
  }
});

// POST /sessions/:id/blocks/:blockId/input - Send raw input bytes to a block
blocks.post('/:id/blocks/:blockId/input', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  const body = await c.req.json().catch(() => ({}));
  const parsed = BlockInputSchema.safeParse(body);

  if (!PaneIdSchema.safeParse(blockId).success || !parsed.success) {
    return c.json({ error: 'Invalid request', issues: parsed.success ? [] : parsed.error.issues }, 400);
  }

  // Same as /prompt: this delivers keystrokes, so an ambiguous name says so.
  const status = await backend.addressStatus(id);
  if (status !== 'ok') {
    return c.json(
      status === 'ambiguous'
        ? { error: `"${id}" names more than one session - address it by session id` }
        : { error: 'Session not found' },
      404,
    );
  }

  try {
    return await withControlSession(id, async (controlSession) => {
      // A pane in another tab is still a live agent; bring it into view rather
      // than refusing to answer it.
      await controlSession.ensurePaneReachable(blockId);
      const panes = await controlSession.listPanes();
      const targetPane = panes.find((p) => p.blockId === blockId);
      if (!targetPane) {
        return c.json({ error: 'Block not found' }, 404);
      }

      const buffer = parsed.data.encoding === 'base64'
        ? Buffer.from(parsed.data.data, 'base64')
        : Buffer.from(parsed.data.data, 'utf-8');
      await controlSession.sendInput(blockId, buffer);

      if (!parsed.data.wait) {
        return c.json({ success: true, blockId: blockId, bytes: buffer.length });
      }

      // Give the TUI time to render before snapshotting.
      if (parsed.data.waitMs > 0) {
        await new Promise(resolve => setTimeout(resolve, parsed.data.waitMs));
      }
      const viewport = await captureViewportSnapshot(controlSession, blockId, parsed.data.lines);
      return c.json({
        success: true,
        blockId: blockId,
        bytes: buffer.length,
        viewport,
      });
    });
  } catch (_error) {
    return c.json({ error: 'Failed to send input' }, 500);
  }
});

// GET /sessions/:id/blocks/:blockId/viewport - Snapshot a pane's current viewport
blocks.get('/:id/blocks/:blockId/viewport', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  const linesParam = c.req.query('lines');
  const lines = linesParam ? Math.max(0, Math.min(500, Number.parseInt(linesParam, 10) || 0)) : 20;

  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }

  const exists = await backend.sessionExists(id);
  if (!exists) {
    return c.json({ error: 'Session not found' }, 404);
  }

  try {
    return await withControlSession(id, async (controlSession) => {
      const panes = await controlSession.listPanes();
      if (!panes.find((p) => p.blockId === blockId)) {
        return c.json({ error: 'Pane not found' }, 404);
      }
      const viewport = await captureViewportSnapshot(controlSession, blockId, lines);
      if (!viewport) {
        return c.json({ error: 'Failed to capture viewport' }, 500);
      }
      return c.json(viewport);
    });
  } catch (_error) {
    return c.json({ error: 'Failed to capture viewport' }, 500);
  }
});

/**
 * The pane as the question reader needs it, or why it cannot be had. Read
 * fresh each time: the answer path calls it again after keys have landed, and
 * the screen is what changed.
 */
async function questionSnapshot(
  id: string,
  blockId: string,
): Promise<{ snapshot: PaneSnapshot } | { error: string; status: 404 }> {
  const { session: ws, ambiguous } = findSessionByAddress(await backend.listSessions(), id);
  if (!ws) {
    return {
      error: ambiguous ? `"${id}" names more than one session - address it by session id` : 'Session not found',
      status: 404,
    };
  }
  const pane = ws.blocks?.find((p) => p.blockId === blockId);
  if (!pane || !ws.instanceId) return { error: 'Pane not found', status: 404 };
  // More than the glasses' 30: a picker whose options carry descriptions can
  // push its own chip out of a shorter window, and without the chip there is
  // no picker.
  // Sakana's prompt is plain output the terminal wrapped, so it can be unwrapped;
  // the others wrap their own.
  const source = pane.agent === 'sakana' ? 'recent_unwrapped' : 'recent';
  const text = await backend.read(backend.paneRefIn(ws.instanceId, blockId), source, { lines: 60 });
  return {
    snapshot: {
      agent: pane.agent,
      agentSessionId: pane.agentSessionId,
      agentStatus: pane.agentStatus,
      text,
    },
  };
}

// GET /sessions/:id/blocks/:blockId/question - The question the pane is waiting on
blocks.get('/:id/blocks/:blockId/question', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  const got = await questionSnapshot(id, blockId);
  if ('error' in got) return c.json({ error: got.error }, got.status);
  const read = await readStructuredQuestion(got.snapshot);
  if (read.status === 'question') rememberServedQuestion(`${id}:${blockId}`, read.question);
  return c.json(publicRead(read));
});

const AnswerBodySchema = z.object({
  questionId: z.string().min(1).max(64),
  choices: z.array(z.number().int().min(0)).min(1).max(32),
  text: z.string().max(4000).optional(),
});

// POST /sessions/:id/blocks/:blockId/answer - Answer the question the pane is waiting on
blocks.post('/:id/blocks/:blockId/answer', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  const parsed = AnswerBodySchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', issues: parsed.error.issues }, 400);
  }

  const got = await questionSnapshot(id, blockId);
  if ('error' in got) return c.json({ error: got.error }, got.status);
  // Read again here rather than trusting what the caller saw: the questionId
  // is checked against the pane as it is now.
  const read = await readStructuredQuestion(got.snapshot);
  const plan = planAnswer(read, parsed.data);
  if (!plan.ok) {
    if (read.status === 'question' && read.question.questionId !== parsed.data.questionId) {
      console.warn(explainMismatch(`${id}:${blockId}`, parsed.data.questionId, read.question).join('\n'));
      // The refusal hands this read back as `current`, and the caller may answer it.
      rememberServedQuestion(`${id}:${blockId}`, read.question);
    }
    return c.json({ error: plan.error, current: publicRead(read) }, plan.status);
  }

  const reread = async () => {
    const again = await questionSnapshot(id, blockId);
    return 'error' in again ? ({ status: 'none' } as const) : readStructuredQuestion(again.snapshot);
  };
  try {
    const result = await withControlSession(id, async (cs) => {
      await cs.ensurePaneReachable(blockId);
      return executeAnswer(plan.steps, {
        write: (data) => cs.sendInput(blockId, Buffer.from(data, 'utf-8')),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        reread,
      });
    });
    if (!result.ok) return c.json({ error: result.error }, 409);
  } catch (_error) {
    return c.json({ error: 'Failed to send answer' }, 500);
  }

  // What the pane shows now: the call's next question, the review screen, or
  // nothing - the caller answers again or is done.
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  const next = await reread();
  if (next.status === 'question') rememberServedQuestion(`${id}:${blockId}`, next.question);
  return c.json({ success: true, next: publicRead(next) });
});

/**
 * A path is pasted into the pane as it is, so it may not carry anything a
 * terminal would act on - a newline would submit, an escape would end the
 * paste early.
 */
const PastedPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => p.startsWith('/') && ![...p].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f), 'Invalid image path');

export const PanePromptSchema = z
  .object({
    text: z.string().default(''),
    images: z.array(PastedPathSchema).max(10).default([]),
  })
  .refine((b) => b.text.trim().length > 0 || b.images.length > 0, 'text or images is required');

/**
 * The keys the chat view presses for its controls. A closed set: the route
 * reaches any pane, and an open one would be a second, unreviewed way to type
 * into it.
 */
/** The screen has redrawn after a key by then. */
const BACKGROUND_SETTLE_MS = 400;

export const PaneKeysSchema = z.object({
  // Esc is the stop button; the arrows and Enter move through a panel Claude
  // Code draws over its input box (`/usage`, `/model`, `/config`). `x` stops a
  // background task, and is pressed alone and only while the tasks panel offers
  // it: anywhere else it is a letter typed into the prompt.
  keys: z
    .array(z.enum(['esc', 'up', 'down', 'left', 'right', 'enter', 'x']))
    .min(1)
    .max(8)
    .refine((keys) => !keys.includes('x') || keys.length === 1, 'x is pressed on its own'),
});

// POST /sessions/:id/blocks/:blockId/keys - Press control keys in one pane
// The chat view's stop button.
blocks.post('/:id/blocks/:blockId/keys', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  const parsed = PaneKeysSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' }, 400);
  }
  const status = await backend.addressStatus(id);
  if (status !== 'ok') {
    return c.json(
      status === 'ambiguous'
        ? { error: `"${id}" names more than one session - address it by session id` }
        : { error: 'Session not found' },
      404,
    );
  }
  if (parsed.data.keys[0] === 'x') {
    const target = await backend.paneRef(id, blockId);
    if (!target) return c.json({ error: 'Session not found' }, 404);
    const screen = await backend.read(target, 'visible');
    const panel = screen ? parseClaudePanel(screen) : null;
    if (!panel || !panelOffersStop(panel)) {
      return c.json({ error: 'The pane is not offering to stop a task' }, 409);
    }
  }
  try {
    const result = await backend.pressKeys(id, blockId, parsed.data.keys);
    if (result === 'missing') return c.json({ error: 'Session not found' }, 404);
    if (parsed.data.keys.includes('x') || parsed.data.keys.includes('esc')) {
      // A task stopped, or the task list closed over a count that changed
      // under it: the badge should not wait out its ten-second schedule.
      void backend.paneRef(id, blockId).then(async (target) => {
        if (!target) return;
        await new Promise((r) => setTimeout(r, BACKGROUND_SETTLE_MS));
        await refreshClaudeBackground(target);
        pushSessionsNow();
      });
    }
    return c.json({ success: true, blockId: blockId });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: `The pane did not take the keys: ${message}` }, 409);
  }
});

const PaneModeSchema = z.object({
  // Bypass is left out: the chat view does not offer it, as the Claude app does not.
  mode: z.enum(['manual', 'acceptEdits', 'plan', 'auto']),
});

// Full access is left out: only a session started with it has it, and Shift+Tab
// never returns to it.
const SakanaModeSchema = z.object({ mode: z.enum(['readOnly', 'workspaceWrite']) });

// GET /sessions/:id/blocks/:blockId/mode - Claude Code's permission mode, read off its footer
blocks.get('/:id/blocks/:blockId/mode', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  const target = await backend.paneRef(id, blockId);
  if (!target) return c.json({ error: 'Session not found' }, 404);
  const [screen, agent] = await Promise.all([backend.read(target, 'visible'), paneAgentOf(target)]);
  if (!screen) return c.json({ mode: null });
  if (agent === 'antigravity') return c.json({ mode: parseAntigravityMode(screen) });
  return c.json({ mode: agent === 'sakana' ? parseSakanaMode(screen) : parseClaudeMode(screen) });
});

// GET /sessions/:id/blocks/:blockId/suggestion - The next prompt Claude Code
// suggests, read off its input box
blocks.get('/:id/blocks/:blockId/suggestion', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  const target = await backend.paneRef(id, blockId);
  if (!target) return c.json({ error: 'Session not found' }, 404);
  const screen = await backend.read(target, 'visible', { ansi: true });
  return c.json({ suggestion: screen ? parseClaudeSuggestion(screen) : null });
});

// GET /sessions/:id/blocks/:blockId/progress - The line Claude Code or Codex
// draws above its input box while a turn runs (verb, elapsed time, tokens)
blocks.get('/:id/blocks/:blockId/progress', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  const target = await backend.paneRef(id, blockId);
  if (!target) return c.json({ error: 'Session not found' }, 404);
  const [screen, agent] = await Promise.all([backend.read(target, 'visible'), paneAgentOf(target)]);
  if (!screen) return c.json({ progress: null });
  if (agent === 'sakana') return c.json({ progress: parseSakanaProgress(screen) });
  if (agent === 'antigravity') return c.json({ progress: parseAntigravityProgress(screen) });
  return c.json({ progress: agent === 'codex' ? parseCodexProgress(screen) : parseClaudeProgress(screen) });
});

// GET /sessions/:id/blocks/:blockId/panel - A panel Claude Code draws over its
// input box (`/usage`, `/model`, `/config`), or a picker Codex draws in its
// place (`/model`, `/permissions`), as text
blocks.get('/:id/blocks/:blockId/panel', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  const target = await backend.paneRef(id, blockId);
  if (!target) return c.json({ error: 'Session not found' }, 404);
  const [screen, agent] = await Promise.all([backend.read(target, 'visible'), paneAgentOf(target)]);
  if (!screen) return c.json({ panel: null });
  if (agent === 'sakana') return c.json({ panel: parseSakanaPanel(screen) });
  if (agent === 'antigravity') return c.json({ panel: parseAntigravityPanel(screen) });
  return c.json({ panel: agent === 'codex' ? parseCodexPanel(screen) : parseClaudePanel(screen) });
});

// PUT /sessions/:id/blocks/:blockId/mode - Cycle to a mode with Shift+Tab
blocks.put('/:id/blocks/:blockId/mode', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  const body = await c.req.json().catch(() => ({}));
  const target = await backend.paneRef(id, blockId);
  if (!target) return c.json({ error: 'Session not found' }, 404);
  const io: ModeIo = {
    read: () => backend.read(target, 'visible'),
    pressShiftTab: () => backend.sendKeys(target, ['shift+tab']),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  const agent = await paneAgentOf(target);
  const sakana = agent === 'sakana';
  const parsed = (sakana ? SakanaModeSchema : PaneModeSchema).safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' }, 400);
  }
  const result = sakana
    ? await cycleToMode(parsed.data.mode as SakanaMode, io, parseSakanaMode)
    : await cycleToMode(parsed.data.mode as ClaudeMode, io, agent === 'antigravity' ? parseAntigravityMode : parseClaudeMode);
  if (!result.ok) return c.json({ error: result.error, mode: result.mode }, 409);
  return c.json({ mode: result.mode });
});

/** The agent the backend detects in a pane, or undefined when it cannot say. */
async function paneAgentOf(ref: string): Promise<string | undefined> {
  try {
    return (await backend.agentPanes()).find((p) => p.ref === ref)?.agent;
  } catch {
    return undefined;
  }
}

// GET /sessions/:id/blocks/:blockId/commands - The person's own slash commands
// and skills for the pane's project, for the chat view's palette
blocks.get('/:id/blocks/:blockId/commands', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  const target = await backend.paneRef(id, blockId);
  if (!target) return c.json({ error: 'Session not found' }, 404);
  const [pane, agent] = await Promise.all([backend.paneDetails(target), paneAgentOf(target)]);
  // The pane's own directory: the agent reads `.claude` from where it was
  // started, and the foreground directory moves with every `cd` in a shell.
  const cwd = pane?.cwd ?? null;
  // Each agent has its own commands; Claude Code's are no use to another.
  if (agent === 'hermes') return c.json({ agent, commands: await hermesSlashCommands(cwd) });
  if (agent === 'codex') return c.json({ agent, commands: await codexSlashCommands(cwd) });
  if (agent === 'sakana') return c.json({ agent, commands: await sakanaSlashCommands(cwd) });
  if (agent === 'antigravity') return c.json({ agent, commands: await antigravitySlashCommands(cwd) });
  if (agent && agent !== 'claude') return c.json({ agent, commands: [] });
  return c.json({ agent: agent ?? 'claude', commands: await listSlashCommands(cwd) });
});

// POST /sessions/:id/blocks/:blockId/prompt - Submit a prompt to one pane's agent
// The chat view's composer. Unlike /prompt it names the pane - a workspace can
// hold two agents - and goes through herdr's agent.prompt rather than a pane
// control stream.
/**
 * Submit a prompt to one block's agent. Both prompt routes end here: the
 * session's own one only chooses the block first.
 */
export async function promptBlock(c: Context, id: string, blockId: string, body: unknown): Promise<Response> {
  const parsed = PanePromptSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' }, 400);
  }
  const { text, images } = parsed.data;

  const status = await backend.addressStatus(id);
  if (status !== 'ok') {
    return c.json(
      status === 'ambiguous'
        ? { error: `"${id}" names more than one session - address it by session id` }
        : { error: 'Session not found' },
      404,
    );
  }

  try {
    const result = await backend.prompt(id, blockId, text, images);
    if (result === 'missing') return c.json({ error: 'Block not found' }, 404);
    if (result === 'no-agent') return c.json({ error: 'No agent is running in this block' }, 409);
    return c.json({ success: true, blockId: blockId });
  } catch (error) {
    // A code rather than the backend's sentence, so the chat can say it in the
    // person's language and point at the question.
    if (isAgentBlocked(error)) {
      return c.json({ error: "The block's agent is waiting for an answer on its screen", code: 'agent-blocked' }, 409);
    }
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: `The block's agent did not take the prompt: ${message}` }, 409);
  }
}

blocks.post('/:id/blocks/:blockId/prompt', async (c) => {
  const id = c.req.param('id');
  const blockId = c.req.param('blockId');
  if (!PaneIdSchema.safeParse(blockId).success) {
    return c.json({ error: 'Invalid block ID' }, 400);
  }
  return promptBlock(c, id, blockId, await c.req.json().catch(() => ({})));
});
