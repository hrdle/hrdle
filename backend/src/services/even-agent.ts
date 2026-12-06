/**
 * Even AI's custom agent, answered by the main.
 *
 * The Even app sends what the wearer said to an OpenAI-shaped chat endpoint
 * with a URL and token the wearer typed in, and shows the answer on the lens.
 * Here that is one prompt to the main and its reply once the turn ends. The
 * protocol is undocumented by Even and was read off the app, so the route logs
 * the shape of each request (never its text) to say what actually arrives.
 *
 * What was read: only the latest utterance matters, the app gives up after
 * about 300 seconds, and it can send the same request twice a few
 * milliseconds apart - which must not become two prompts to the main.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ExtendedSessionResponse } from '../../../shared/types';
import { atomicWriteFile, ensureDataDir } from '../utils/storage';

/** Under the app's ~300s, so the answer we have is sent before it gives up. */
export const ANSWER_WITHIN_MS = 280_000;
/** About what the lens shows of one answer. */
export const ANSWER_MAX_CHARS = 450;
/** A cut closer to the start than this throws away too much to end on a line. */
const MIN_KEPT_AT_LINE = 0.6;
const POLL_MS = 1500;
/** The same words again inside this window are the same request. */
const DEDUPE_MS = 30_000;

export type AskOutcome =
  | { kind: 'answer'; text: string }
  | { kind: 'busy' }
  | { kind: 'no-main' }
  | { kind: 'blocked' }
  | { kind: 'failed' }
  | { kind: 'still-working' };

export interface AskDeps {
  listSessions(): Promise<ExtendedSessionResponse[]>;
  prompt(sessionId: string, paneId: string, text: string): Promise<'ok' | 'missing' | 'no-agent' | 'blocked'>;
  lastReply(agentSessionId: string): Promise<{ text: string; at?: string } | undefined>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

function mainPane(sessions: ExtendedSessionResponse[]) {
  const main = sessions.find((s) => s.main && !s.id.startsWith('peer:'));
  if (!main) return undefined;
  const pane = main.panes?.find((p) => p.agent === 'claude') ?? main.panes?.[0];
  return pane ? { main, pane } : undefined;
}

export async function askMain(
  text: string,
  deps: AskDeps,
  within = ANSWER_WITHIN_MS,
  signal?: AbortSignal,
): Promise<AskOutcome> {
  const target = mainPane(await deps.listSessions());
  if (!target) return { kind: 'no-main' };

  // What the main last said before this prompt: the answer is whatever comes
  // after it, in whichever conversation the pane holds by then.
  const before = target.pane.agentSessionId ? await deps.lastReply(target.pane.agentSessionId) : undefined;
  const sentAt = deps.now();
  const sent = await deps.prompt(target.main.id, target.pane.paneId, text);
  if (sent === 'blocked') return { kind: 'blocked' };
  if (sent !== 'ok') return { kind: 'failed' };

  while (deps.now() - sentAt < within) {
    await deps.sleep(POLL_MS);
    // Nobody is waiting for the answer any more; it is in the main's chat.
    if (signal?.aborted) return { kind: 'still-working' };
    const now = mainPane(await deps.listSessions());
    if (!now?.pane.agentSessionId) continue;
    if (now.pane.indicatorState === 'processing') continue;
    const reply = await deps.lastReply(now.pane.agentSessionId);
    if (!reply) continue;
    // Only a reply stamped after the prompt: anything else may be the owner's
    // own conversation with the main, which must not go to Even.
    const at = reply.at ? Date.parse(reply.at) : Number.NaN;
    const isNew = reply.at !== before?.at && !Number.isNaN(at) && at >= sentAt - 1000;
    if (isNew) return { kind: 'answer', text: reply.text };
  }
  return { kind: 'still-working' };
}

/**
 * An answer cut to what the lens shows, ending in `suffix` so the wearer knows
 * there is more and where it is. The cut falls at the end of a line when one is
 * near, so a list never ends on half an item.
 */
export function fitForLens(text: string, maxChars: number, suffix: string): string {
  // Code points, not UTF-16 units: a cut through a surrogate pair is a broken
  // glyph on the lens.
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  const budget = Math.max(0, maxChars - Array.from(suffix).length - 1);
  const head = chars.slice(0, budget).join('');
  const lineEnd = head.lastIndexOf('\n');
  const kept = lineEnd >= head.length * MIN_KEPT_AT_LINE ? head.slice(0, lineEnd) : head;
  return `${kept.trimEnd()}\n${suffix}`;
}

/**
 * One ask at a time. A second utterance while the main is still answering the
 * first is refused rather than queued: two prompts in flight make "the reply
 * after mine" ambiguous, and a token holder could otherwise stack up prompts
 * and pollers without bound.
 */
export function createSingleFlight() {
  let busy = false;
  return async (ask: () => Promise<AskOutcome>): Promise<AskOutcome> => {
    if (busy) return { kind: 'busy' };
    busy = true;
    try {
      return await ask();
    } finally {
      busy = false;
    }
  };
}

/**
 * One ask per utterance. The app's duplicate arrives while the first is still
 * waiting on the main, so it shares that wait rather than prompting again.
 */
export function createDeduper(now: () => number = Date.now) {
  const inflight = new Map<string, { at: number; result: Promise<AskOutcome> }>();
  return (text: string, ask: () => Promise<AskOutcome>): Promise<AskOutcome> => {
    for (const [key, entry] of inflight) {
      if (now() - entry.at > DEDUPE_MS) inflight.delete(key);
    }
    const existing = inflight.get(text);
    if (existing) return existing.result;
    const result = ask();
    inflight.set(text, { at: now(), result });
    return result;
  };
}

/** The text of the latest user message, whatever shape `content` takes. */
export function latestUtterance(body: unknown): string | undefined {
  const messages = (body as { messages?: unknown })?.messages;
  if (!Array.isArray(messages)) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; content?: unknown };
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content.trim() || undefined;
    if (Array.isArray(m.content)) {
      const text = m.content
        .map((part: { type?: string; text?: unknown }) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : ''))
        .join('')
        .trim();
      return text || undefined;
    }
  }
  return undefined;
}

const TOKEN_FILE = 'even-agent.json';

/**
 * The token the wearer types into Even's agent settings. Its own secret rather
 * than the server password: it is typed on a phone into another company's app,
 * and deleting the file revokes it without touching anything else.
 */
export async function evenAgentToken(): Promise<string> {
  const path = join(await ensureDataDir(), TOKEN_FILE);
  // Read each time rather than cached, so deleting the file revokes at once.
  // Only a missing file issues a new token: anything else (a full fd table, a
  // half-read) would otherwise silently revoke the one in the Even app.
  let raw: string;
  try {
    raw = await readFile(path, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    issuing ??= rotateEvenAgentToken().finally(() => {
      issuing = null;
    });
    return issuing;
  }
  const stored = JSON.parse(raw) as { token?: unknown };
  if (typeof stored.token === 'string' && stored.token.length >= 32) return stored.token;
  throw new Error(`${TOKEN_FILE} holds no token`);
}

/** Two first requests at once issue one token, not two that disagree. */
let issuing: Promise<string> | null = null;

/** A new token; the old one stops working at once. */
export async function rotateEvenAgentToken(): Promise<string> {
  const path = join(await ensureDataDir(), TOKEN_FILE);
  const token = randomBytes(24).toString('base64url');
  await atomicWriteFile(path, `${JSON.stringify({ token }, null, 2)}\n`, 0o600);
  return token;
}

export function tokenMatches(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
