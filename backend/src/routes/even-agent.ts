/**
 * `POST /api/even-agent[/v1]/chat/completions` - Even AI's custom agent.
 *
 * Authenticated by its own bearer token (`services/even-agent.ts`), not by the
 * server password, so it is mounted outside the password middleware.
 */

import { Hono } from 'hono';
import { EVEN_AI_MARKER } from '../../../shared/types';
import { bodyLimit } from 'hono/body-limit';
import { isAgentBlocked } from '../services/backend/types';
import {
  ANSWER_MAX_CHARS,
  type AskOutcome,
  askMain,
  createDeduper,
  createSingleFlight,
  evenAgentToken,
  fitForLens,
  rotateEvenAgentToken,
  latestUtterance,
  tokenMatches,
} from '../services/even-agent';
import { claudeLastReply, replyPlainText } from '../services/main-reply';
import { loadMainSettings, mainAvailable } from '../services/main-settings';
import { buildSessionsList } from '../services/session-list';
import { backend } from '../services/backend';
import { tIn } from '../i18n';

export const evenAgent = new Hono();

const dedupe = createDeduper();
const singleFlight = createSingleFlight();

/** A spoken sentence, with room to spare; anything longer is not one. */
const MAX_UTTERANCE = 2000;

/**
 * Bytes while the main works. Bun closes a request after `idleTimeout`
 * (120s) without traffic, and an answer can take longer than that; a JSON
 * parser skips leading whitespace, and SSE skips comment lines.
 */
const KEEPALIVE_MS = 20_000;

/**
 * The wearer's language, from what they said: the server's locale is the
 * machine's, and Even sends no language of its own.
 */
export function replyLanguage(utterance: string): 'ja' | 'en' {
  return /[\u3040-\u30ff\u3400-\u9fff]/.test(utterance) ? 'ja' : 'en';
}

/** Never logged: the agent token rides in Authorization. */
const SECRET_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization']);

/**
 * Every header the Even app sent, for telling a request from the glasses apart
 * from one typed on the phone: the body carries only `model` and `messages`,
 * so if the app says where it came from at all, it says it here.
 */
export function describeHeaders(headers: Headers): string {
  const parts: string[] = [];
  headers.forEach((value, name) => {
    if (SECRET_HEADERS.has(name.toLowerCase())) return;
    const shown = value.length > 120 ? `${value.slice(0, 119)}…` : value;
    parts.push(`${name}=${JSON.stringify(shown)}`);
  });
  return parts.sort().join(' ');
}

function outcomeText(outcome: AskOutcome, lang: 'ja' | 'en'): string {
  const t = (key: string) => tIn(lang, key);
  switch (outcome.kind) {
    case 'answer':
      return fitForLens(outcome.text, ANSWER_MAX_CHARS, t('evenAgent.truncated'));
    case 'no-main':
      return t('evenAgent.noMain');
    case 'blocked':
      return t('evenAgent.blocked');
    case 'still-working':
      return t('evenAgent.stillWorking');
    case 'busy':
      return t('evenAgent.busy');
    default:
      return t('evenAgent.failed');
  }
}

async function handle(c: import('hono').Context) {
  const auth = c.req.header('Authorization');
  const given = auth?.replace(/^Bearer\s+/i, '');
  if (!tokenMatches(given, await evenAgentToken())) {
    console.warn('[even-agent] refused: bad or missing token');
    return c.json({ error: { message: 'invalid token', type: 'invalid_request_error' } }, 401);
  }

  const body = await c.req.json().catch(() => null);
  const messages = (body as { messages?: unknown[] } | null)?.messages;
  // The shape, never the words: the protocol is read off the app, and this
  // is how a change in what it sends gets noticed.
  console.log(
    `[even-agent] ${c.req.path} model=${(body as { model?: string } | null)?.model ?? '-'} ` +
      `stream=${(body as { stream?: boolean } | null)?.stream === true} ` +
      `messages=${Array.isArray(messages) ? messages.map((m) => (m as { role?: string })?.role).join(',') : '-'} ` +
      `keys=${body ? Object.keys(body).join(',') : '-'}`,
  );
  console.log(`[even-agent] headers ${describeHeaders(c.req.raw.headers)}`);

  const text = latestUtterance(body);
  if (!text) return c.json({ error: { message: 'no user message', type: 'invalid_request_error' } }, 400);
  if (text.length > MAX_UTTERANCE) {
    return c.json({ error: { message: 'message too long', type: 'invalid_request_error' } }, 413);
  }
  const signal = c.req.raw.signal;
  const stream = (body as { stream?: boolean }).stream === true;
  const model = (body as { model?: string }).model ?? 'hrdle-main';

  const started = Date.now();
  const result = dedupe(text, () =>
    singleFlight(() => askMain(text, {
      listSessions: buildSessionsList,
      prompt: async (sessionId, paneId, prompt) => {
        try {
          return await backend.prompt(sessionId, paneId, `${EVEN_AI_MARKER} ${prompt}`);
        } catch (error) {
          if (isAgentBlocked(error)) return 'blocked';
          throw error;
        }
      },
      lastReply: (id) => claudeLastReply(id, undefined, replyPlainText),
      now: Date.now,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    }, undefined, signal)).catch((error) => {
      console.error(`[even-agent] ask failed: ${error}`);
      return { kind: 'failed' } as AskOutcome;
    }),
  );

  const id = `chatcmpl-${started.toString(36)}`;
  const created = Math.floor(started / 1000);
  const encoder = new TextEncoder();

  // The client can go away mid-wait (the app's own timeout, a dropped
  // connection); after that every enqueue throws, so each one checks.
  let closed = false;
  let keepalive: ReturnType<typeof setInterval> | undefined;
  const send = (controller: ReadableStreamDefaultController<Uint8Array>, chunk: string) => {
    if (closed) return;
    try {
      controller.enqueue(encoder.encode(chunk));
    } catch {
      closed = true;
      clearInterval(keepalive);
    }
  };

  const body$ = new ReadableStream<Uint8Array>({
    async start(controller) {
      keepalive = setInterval(() => send(controller, stream ? ': waiting\n\n' : ' '), KEEPALIVE_MS);
      const outcome = await result;
      clearInterval(keepalive);
      if (closed) {
        console.log(`[even-agent] ${outcome.kind}, but the client had gone`);
        return;
      }
      const content = outcomeText(outcome, replyLanguage(text));
      console.log(`[even-agent] ${outcome.kind} after ${Math.round((Date.now() - started) / 1000)}s`);
      if (stream) {
        const chunk = (delta: object, finish: string | null) =>
          `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        send(controller, chunk({ role: 'assistant', content }, null));
        send(controller, chunk({}, 'stop'));
        send(controller, 'data: [DONE]\n\n');
      } else {
        send(
          controller,
            JSON.stringify({
              id,
              object: 'chat.completion',
              created,
              model,
              choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            }),
        );
      }
      if (!closed) {
        try {
          controller.close();
        } catch {
          // Already gone.
        }
      }
    },
    cancel() {
      closed = true;
      clearInterval(keepalive);
    },
  });

  return new Response(body$, {
    headers: {
      'Content-Type': stream ? 'text/event-stream; charset=utf-8' : 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

// A chat request is a sentence or two; this stops a token holder from
// sending gigabytes before the length check ever runs.
const limit = bodyLimit({ maxSize: 64 * 1024 });
evenAgent.post('/chat/completions', limit, handle);
evenAgent.post('/v1/chat/completions', limit, handle);
evenAgent.post('/', limit, handle);
evenAgent.post('/v1', limit, handle);

/**
 * The Even app's check before it saves the settings: a GET of the URL as
 * typed, and anything but a 2xx reads as "could not connect". Answered with
 * an OpenAI-style model list. A wrong token is refused so the check can say
 * so; whether the app sends one at all is logged, because nothing documents it.
 */
async function check(c: import('hono').Context) {
  const auth = c.req.header('Authorization');
  const given = auth?.replace(/^Bearer\s+/i, '');
  const valid = given ? tokenMatches(given, await evenAgentToken()) : false;
  console.log(`[even-agent] check ${c.req.path} auth=${given ? (valid ? 'valid' : 'invalid') : 'absent'}`);
  console.log(`[even-agent] headers ${describeHeaders(c.req.raw.headers)}`);
  if (given && !valid) {
    return c.json({ error: { message: 'invalid token', type: 'invalid_request_error' } }, 401);
  }
  c.header('Cache-Control', 'no-store');
  return c.json({ object: 'list', data: [{ id: 'hrdle-main', object: 'model', owned_by: 'hrdle' }] });
}

evenAgent.get('/', check);
evenAgent.get('/v1', check);
evenAgent.get('/models', check);
evenAgent.get('/v1/models', check);

// The settings screen's copy of what to type into the Even app. Behind the
// password like the rest of the API (index.ts), unlike the chat route.
evenAgent.get('/config', async (c) => {
  c.header('Cache-Control', 'no-store');
  // Without the main nothing answers, so a screen offering the token would
  // set up something that can only reply "not running".
  const mainEnabled = mainAvailable() && (await loadMainSettings()).enabled;
  return c.json({ token: await evenAgentToken(), mainEnabled });
});

evenAgent.post('/token/rotate', async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ token: await rotateEvenAgentToken() });
});
