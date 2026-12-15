import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { Hono } from 'hono';
import { broadcastToMuxClients } from './mux/connections';
import type { IndicatorState } from '../../../shared/types';
import {
  postHookRelay,
  resolveHookTarget,
} from '../services/glasses-relay';
import { sendPush, type PushResult } from '../services/push';
import { IDENTITY } from '../../../shared/identity';
import { readCodexTurnEnd } from '../services/codex';
import { readSakanaTurnEnd } from '../services/sakana';
import { readGeminiTurnEnd } from '../services/gemini';

/** `/home/you/repos/thing` -> `~/repos/thing`, which is what the browser
 *  notification has always used as its title. */
function shortPath(cwd?: string): string {
  if (!cwd) return '';
  const home = homedir();
  return cwd === home ? '~' : cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd;
}

// Read only the trailing slice of a transcript instead of the whole file.
// Active Claude sessions produce multi-MB .jsonl transcripts; the previous
// "readFile + split('\\n')" path showed up at ~16% of CPU in profiling
// because every hook event re-parsed the entire history.
// 256 KB is enough to comfortably contain 50 trailing JSONL entries even
// for entries with large tool_result blocks.
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;

async function readTrailingLines(path: string, lineCount: number): Promise<string[]> {
  const file = Bun.file(path);
  const size = file.size;
  if (size === 0) return [];
  const offset = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
  const slice = offset === 0 ? file : file.slice(offset);
  const content = await slice.text();
  const lines = content.split('\n');
  // The first line may be a partial JSONL record when we sliced mid-file;
  // drop it so JSON.parse below doesn't fail on a truncated entry.
  if (offset > 0) lines.shift();
  return lines.slice(-lineCount);
}

// /api/notify is unauthenticated (local hooks call into it), so the
// transcript_path in the request body cannot be trusted: generateSmartMessage
// reads the file and broadcasts text fragments of it to every connected
// client. Only real transcript locations (the agent CLIs' state dirs) may be
// read. Symlinks are resolved before the prefix check.
export async function isAllowedTranscriptPath(path: string): Promise<boolean> {
  let resolved: string;
  try {
    resolved = await realpath(path);
  } catch {
    return false;
  }
  for (const dir of ['.claude', '.codex', '.grok', '.pi']) {
    const root = await realpath(`${homedir()}/${dir}`).catch(() => null);
    if (root && resolved.startsWith(`${root}/`)) return true;
  }
  return false;
}

/**
 * The line a hook event is announced with. Claude Code's Stop hook carries the
 * answer itself, which beats the transcript: the final message may not be
 * written there yet. An agent with no transcript file (Hermes keeps SQLite) is
 * described by the in-process watcher that saw the turn end.
 */
export const turnMessageDeps = { readCodexTurnEnd, readSakanaTurnEnd, readGeminiTurnEnd, now: () => Date.now() };

/** A turn's end older than this is not the one being announced. */
const TURN_END_FRESH_MS = 2 * 60 * 1000;

export async function turnMessage(body: Record<string, unknown>): Promise<string | undefined> {
  if (typeof body.last_assistant_message === 'string') {
    const line = firstAnswerLine(body.last_assistant_message);
    if (line) return line;
  }
  const transcriptPath = body.transcript_path;
  if (typeof transcriptPath === 'string' && (await isAllowedTranscriptPath(transcriptPath))) {
    const line = await generateSmartMessage(transcriptPath);
    if (line) return line;
  }
  if (typeof body.turn_summary === 'string') return body.turn_summary;
  // Codex reports no summary with its status, but its rollout has the answer
  // that ended the turn. Only on a Stop: on a question it would be the answer
  // to the turn before.
  if (body.agent === 'codex' && body.hook_event_name === 'Stop' && typeof body.session_id === 'string') {
    const end = turnMessageDeps.readCodexTurnEnd(body.session_id);
    const at = end?.at ? Date.parse(end.at) : Number.NaN;
    if (end?.text && turnMessageDeps.now() - at < TURN_END_FRESH_MS) return firstAnswerLine(end.text);
  }
  // Sakana Code reports no summary either; its transcript has the answer, or
  // the error the turn failed with.
  if (body.agent === 'sakana' && body.hook_event_name === 'Stop' && typeof body.session_id === 'string') {
    const end = turnMessageDeps.readSakanaTurnEnd(body.session_id);
    const at = end?.at ? Date.parse(end.at) : Number.NaN;
    if (end && turnMessageDeps.now() - at < TURN_END_FRESH_MS) return firstAnswerLine(end.text);
  }
  if (body.agent === 'gemini' && body.hook_event_name === 'Stop' && typeof body.session_id === 'string') {
    const end = turnMessageDeps.readGeminiTurnEnd(body.session_id);
    const at = end?.at ? Date.parse(end.at) : Number.NaN;
    if (end && turnMessageDeps.now() - at < TURN_END_FRESH_MS) return firstAnswerLine(end.text);
  }
  return undefined;
}

/**
 * Grok Build sends hook JSON with camelCase keys and snake_case event names
 * (`{"hookEventName":"stop","sessionId":...,"transcriptPath":...}`) — even for
 * hooks it loaded from Claude's settings.json via its compat layer. Map that
 * shape onto the Claude field names the rest of this route understands.
 * Bodies already in Claude shape pass through untouched.
 */
const GROK_EVENT_NAMES: Record<string, string> = {
  stop: 'Stop',
  notification: 'Notification',
  subagent_stop: 'SubagentStop',
  post_tool_use: 'PostToolUse',
  pre_tool_use: 'PreToolUse',
  user_prompt_submit: 'UserPromptSubmit',
  session_start: 'SessionStart',
  session_end: 'SessionEnd',
};

export function normalizeHookBody(body: Record<string, unknown>): Record<string, unknown> {
  if (body.hook_event_name || typeof body.hookEventName !== 'string') return body;
  const { hookEventName, sessionId, transcriptPath, toolName, ...rest } = body;
  const normalized: Record<string, unknown> = {
    ...rest,
    hook_event_name: GROK_EVENT_NAMES[hookEventName as string] ?? hookEventName,
  };
  if (typeof sessionId === 'string') normalized.session_id = sessionId;
  if (typeof transcriptPath === 'string') normalized.transcript_path = transcriptPath;
  if (typeof toolName === 'string') normalized.tool_name = toolName;
  return normalized;
}

/**
 * Builds a notification message from a Grok transcript (updates.jsonl, the
 * JSON-RPC session/update stream). The agent_message_chunks after the last
 * user_message_chunk are concatenated and treated as the final response.
 */
function generateGrokSmartMessage(entries: Array<Record<string, unknown>>): string | undefined {
  let responseText = '';
  for (const entry of entries) {
    const update = (entry.params as { update?: Record<string, unknown> } | undefined)?.update;
    if (!update) continue;
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
        responseText = '';
        break;
      case 'agent_message_chunk': {
        const text = (update.content as { text?: string } | undefined)?.text;
        if (typeof text === 'string') responseText += text;
        break;
      }
      case 'tool_call': {
        // Chunks before a tool call are intermediate narration; the summary
        // should quote the FINAL message of the turn (same as the Claude path).
        responseText = '';
        break;
      }
    }
  }

  return firstAnswerLine(responseText);
}

/**
 * The same message out of a pi transcript. Its records are `{type: "message",
 * message: {role, content}}` where Claude's are `{type: "assistant", ...}`, a
 * tool call is a `toolCall` block, and the text that ends the turn is the last
 * assistant text after the last tool call.
 */
export function generatePiSmartMessage(entries: Array<Record<string, unknown>>): string | undefined {
  let responseText = '';
  for (const entry of entries) {
    if (entry.type !== 'message') continue;
    const message = entry.message as { role?: string; content?: unknown } | undefined;
    if (!message) continue;
    if (message.role === 'user') {
      responseText = '';
      continue;
    }
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const block of message.content as Array<{ type?: string; name?: string; text?: string }>) {
      if (block.type === 'toolCall') {
        responseText = '';
      } else if (block.type === 'text' && typeof block.text === 'string') {
        responseText = block.text;
      }
    }
  }
  return firstAnswerLine(responseText);
}

/**
 * A finished turn as one notification line: the first prose line of its last
 * answer. Undefined when the answer has none, so the route falls back to the
 * event's generic text rather than showing an empty body.
 */
export function firstAnswerLine(responseText: string): string | undefined {
  let inCodeBlock = false;
  for (const line of responseText.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) { inCodeBlock = !inCodeBlock; continue; }
    if (inCodeBlock) continue;
    if (trimmed && trimmed.length > 5) {
      return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
    }
  }
  return undefined;
}

/** A person's prompt, as opposed to a tool result, which is also a `user` record. */
function isPromptEntry(entry: { type?: string; message?: { content?: unknown } }): boolean {
  if (entry.type !== 'user') return false;
  const content = entry.message?.content;
  if (typeof content === 'string') return true;
  return Array.isArray(content) && !content.some((block) => block?.type === 'tool_result');
}

/**
 * The last answer of the current turn in a Claude Code transcript. Claude Code
 * writes the turn's final message after the Stop hook can already be running,
 * so walking past the prompt would quote the previous turn's answer.
 */
// biome-ignore lint/suspicious/noExplicitAny: parsed JSONL records
export function generateClaudeSmartMessage(entries: any[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (isPromptEntry(entry)) return undefined;
    if (entry.type !== 'assistant') continue;
    const content = entry.message?.content || [];
    for (let j = content.length - 1; j >= 0; j--) {
      if (content[j].type !== 'text') continue;
      const line = firstAnswerLine(content[j].text || '');
      if (line) return line;
    }
  }

  return undefined;
}

/** Builds a context-aware notification message from a transcript file */
async function generateSmartMessage(transcriptPath: string): Promise<string | undefined> {
  try {
    const recentLines = await readTrailingLines(transcriptPath, 50);
    const entries = [];
    for (const line of recentLines) {
      if (!line) continue;
      try { entries.push(JSON.parse(line)); } catch {}
    }

    // A Grok transcript has a different line shape than Claude's .jsonl, so it takes its own path
    if (entries.some((e) => e?.method === 'session/update')) {
      return generateGrokSmartMessage(entries);
    }
    if (entries.some((e) => e?.type === 'message' && e?.message?.role)) {
      return generatePiSmartMessage(entries);
    }

    return generateClaudeSmartMessage(entries);
  } catch {
    return undefined;
  }
}

const notify = new Hono();

// Temporary indicatorState override driven by hook events
// ccSessionId -> { state, expiresAt }
const stateOverrides = new Map<string, { state: IndicatorState; expiresAt: number; toolName?: string }>();
// The TTL is a safety valve; Stop and PostToolUse/PreToolUse overwrite it explicitly.
const OVERRIDE_TTL = 24 * 60 * 60_000; // 24 hours
// `/api/notify` is intentionally unauthenticated (local hooks call into it),
// so a network attacker can flood the endpoint with arbitrary session_ids to
// blow up `stateOverrides`. Validate the id format and bound the Map size so a
// flood costs O(MAX) memory rather than O(requests).
const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_OVERRIDE_ENTRIES = 500;

function evictStateOverrides(): void {
  const now = Date.now();
  for (const [key, entry] of stateOverrides) {
    if (entry.expiresAt <= now) stateOverrides.delete(key);
  }
  while (stateOverrides.size > MAX_OVERRIDE_ENTRIES) {
    const oldest = stateOverrides.keys().next().value;
    if (oldest === undefined) break;
    stateOverrides.delete(oldest);
  }
}

/**
 * What the glasses say about an event, when the transcript gave us nothing
 * better. Mirrors the browser notification's own fallback bodies so the two
 * channels describe the same event in the same words.
 */
const HOOK_RELAY_TEXT: Record<string, string> = {
  Stop: 'Response complete',
  Notification: 'Waiting for your input',
  SubagentStop: 'Subagent finished',
  TaskCompleted: 'Task complete',
  PostToolUse: 'Waiting for your input',
};

function hookEventToState(event: string, toolName?: string): IndicatorState | null {
  switch (event) {
    case 'Stop':
    case 'Notification':
    case 'SubagentStop':
      return 'completed';
    case 'PostToolUse':
      if (toolName === 'AskUserQuestion') return 'waiting_input';
      return null;
    case 'PreToolUse':
      if (toolName === 'AskUserQuestion') return 'waiting_input';
      return 'processing';
    case 'UserPromptSubmit':
      return 'processing';
    default:
      return null;
  }
}

/** Applies the override when the session list is built */
export function getIndicatorOverride(ccSessionId: string): { state: IndicatorState; toolName?: string } | null {
  const override = stateOverrides.get(ccSessionId);
  if (!override) return null;
  if (Date.now() > override.expiresAt) {
    stateOverrides.delete(ccSessionId);
    return null;
  }
  return { state: override.state, toolName: override.toolName };
}

/**
 * Receives Claude Code / Codex hook events and broadcasts them to every client
 * over the WebSocket. Meant to be called from Stop, Notification and similar hooks.
 *
 * Request body: the hook's stdin JSON, passed through unchanged
 * {
 *   "hook_event_name": "Stop" | "Notification" | ...,
 *   "session_id": "...",
 *   "cwd": "/path/to/project",
 *   ...other hook-specific fields
 * }
 */
notify.post('/', async (c) => {
  try {
    const body = normalizeHookBody(await c.req.json());
    const event = String(body.hook_event_name || body.event || 'unknown');
    const cwd = body.cwd as string | undefined;
    const sessionId = body.session_id as string | undefined;

    // Put the hook-specific fields into data
    const workspaceId = typeof body.workspace_id === 'string' ? body.workspace_id : undefined;
    const blockId = typeof body.block_id === 'string' ? body.block_id : undefined;
    const { hook_event_name, cwd: _cwd, session_id: _sid, transcript_path: _tp, turn_summary: _ts, last_assistant_message: _lam, workspace_id: _wid, block_id: _bid, ...rest } = body;

    // Store the indicatorState override
    // session_id must look like a real agent session id (Claude/Codex UUIDs,
    // herdr workspace labels). Reject anything that doesn't and bound the Map so
    // an unauth flood costs O(MAX) memory, not O(requests).
    if (sessionId && SESSION_ID_RE.test(sessionId)) {
      const toolName = body.tool_name as string | undefined;
      const newState = hookEventToState(event, toolName);
      if (newState) {
        const ttl = OVERRIDE_TTL;
        evictStateOverrides();
        // Keep the tool name from either side of the tool call: PreToolUse is
        // optional now that herdr reports `blocked` on its own, so
        // PostToolUse/AskUserQuestion has to be able to name the question.
        const carriesToolName = event === 'PreToolUse' || event === 'PostToolUse';
        stateOverrides.set(sessionId, { state: newState, expiresAt: Date.now() + ttl, toolName: carriesToolName ? toolName : undefined });
      }
    }

    // Build a smarter message out of the transcript
    const message = await turnMessage(body);

    // Skip notification for status-only events (no browser notification needed)
    if (event !== 'UserPromptSubmit' && event !== 'PreToolUse') {
      // While the glasses are on they take the notification and the browser
      // stays quiet: the user is wearing the thing that already told them, and
      // a phone buzzing about the same event is noise. Anything that keeps the
      // relay item from landing — no glasses, an unresolvable session, the
      // per-session rate limit — leaves this false and the push goes out as it
      // always did. Losing a notification is the worse failure of the two.
      let deliveredToGlasses = false;
      // Recorded whether or not glasses are on *this* machine.
      //
      // The count is the wearers here, and a wearer on another machine reads
      // these through it. A completion happens once, so skipping the record
      // because nobody is looking here is the same as never having been told -
      // which is what a peer's session finishing did, every time.
      //
      // `deliveredToGlasses` still comes from `postHookRelay`, which counts
      // only wearers here: this machine cannot know whether the one on the
      // other machine saw it, and losing a notification is the worse failure.
      try {
        const target = workspaceId ? { sessionId: workspaceId, blockId } : await resolveHookTarget(sessionId, cwd);
        if (target) {
          deliveredToGlasses = postHookRelay({
            sessionId: target.sessionId,
            blockId: target.blockId,
            text: message || HOOK_RELAY_TEXT[event] || `Hook: ${event}`,
          });
        }
      } catch (err) {
        console.warn('[notify] glasses relay failed:', err);
      }
      // What a tap opens: the agent's session, else the workspace it ran in.
      const openTarget = sessionId ?? workspaceId;
      const hookMsg = {
        type: 'hook-event',
        event,
        cwd,
        sessionId: openTarget,
        message,
        data: Object.keys(rest).length > 0 ? rest : undefined,
        ...(deliveredToGlasses ? { deliveredToGlasses: true } : {}),
      };
      broadcastToMuxClients(hookMsg);

      // The same event again, by a route that does not need anything of ours to
      // be awake. The broadcast above only reaches a page that is running, and
      // on Android it usually is not — the tab is frozen when the screen goes
      // off and the server cuts the socket a minute later, so most events were
      // being sent to nobody. A push is delivered by the operating system.
      //
      // Sent whatever `deliveredToGlasses` says.
      //
      // That flag claims a wearer has been told, and it cannot: it is set when a
      // relay item was created, and the only thing that establishes is that the
      // glasses app holds a socket. `isWearing` is unusable — the protobuf omits
      // zero values, so `false` covers both "not worn" and "the host never filled
      // this in", and it read `false` across every sample taken while the glasses
      // were on someone's face. `connectType` has read `none` on every event
      // recorded so far, including while the app was drawing. On 2026-07-31 the
      // G2 returned to its home screen with the app still running and still
      // subscribed, so the panel showed nothing while the flag stayed up.
      //
      // Two notifications for one event is a nuisance. A silent phone because an
      // app was running with its glasses in a case is the failure this whole
      // path exists to prevent, and the comment in `glasses-relay.ts` says which
      // way to fall: losing a notification is the worse failure of the two.
      //
      // The flag stays on the wire. When the glasses can say they are being
      // worn, suppression becomes correct again and this is where it goes.
      void sendPush({
        title: shortPath(cwd) || IDENTITY.productName,
        body: message || HOOK_RELAY_TEXT[event] || `Hook: ${event}`,
        // `sw-notification.js` already opens `/?notify-session=…` when no
        // window is focused, and posts the id to one that is. Same route.
        url: openTarget ? `/?notify-session=${encodeURIComponent(openTarget)}` : '/',
      }).then((r: PushResult) => {
        if (r.sent || r.pruned || r.failed) {
          console.log(`[push] sent=${r.sent} pruned=${r.pruned} failed=${r.failed}`);
        }
      });
    }

    return c.json({ ok: true });
  } catch {
    return c.json({ error: 'Invalid request body' }, 400);
  }
});

export { notify };
