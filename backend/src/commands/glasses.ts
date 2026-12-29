/**
 * hrdle glasses - POSTs a note written by the agent itself to the G2 glasses
 * relay channel.
 *
 *   hrdle glasses "Tests are green. Ship it?" --kind waiting --choices "ship,hold"
 *   hrdle glasses "Build finished" --kind info
 *
 * Session resolution is `session-target.ts` (cwd, then /proc ancestry, then
 * --session). It posts to both the production and dev ports, as notify does
 * (-p targets a single one), but says when no glasses showed the note: the
 * server takes one with the glasses app closed, and an agent that reads that as
 * delivered tells the person nothing.
 *
 * Exit codes: 0 sent to the glasses, 1 failed, 4 no glasses connected.
 */

import { IDENTITY } from '../../../shared/identity';
import { type ResolvedTarget, resolveOwnSession } from './session-target';

// Derived from identity, same as notify.ts. Hardcoding these would keep
// posting to the old product's port after a rename, where the receiving side
// only sees a session it cannot resolve.
const PRODUCTION_PORT = IDENTITY.defaultPort;
const DEV_PORT = IDENTITY.devPort;

export interface GlassesCliOptions {
  text?: string;
  kind: 'waiting' | 'info';
  choices?: string[];
  session?: string;
  port: number;
}

/** What one server said of the note. */
export interface RelayAnswer {
  ok: boolean;
  status: number;
  /** Glasses connected to it. Absent from a server older than the field. */
  glasses?: number;
}

async function postRelay(port: number, body: Record<string, unknown>): Promise<RelayAnswer> {
  const res = await fetch(`https://localhost:${port}/api/glasses/relay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = (await res.json().catch(() => ({}))) as { glasses?: unknown };
  return { ok: res.ok, status: res.status, glasses: typeof answer.glasses === 'number' ? answer.glasses : undefined };
}

/** What to tell the agent, given the servers that answered. */
export function relayOutcome(answers: RelayAnswer[], kind: GlassesCliOptions['kind']): { code: number; message?: string } {
  const taken = answers.filter((a) => a.ok);
  if (taken.some((a) => a.glasses)) return { code: 0 };
  const refused = answers.find((a) => !a.ok);
  if (refused) {
    const why =
      refused.status === 409
        ? 'an earlier question from here is still unanswered, and it stays'
        : refused.status === 429
          ? 'too many notes in the last minute'
          : `the server returned ${refused.status}`;
    return { code: 1, message: `error: the note was not taken: ${why}` };
  }
  if (taken.length === 0) return { code: 1, message: `error: cannot reach ${IDENTITY.productName}` };
  if (taken.some((a) => a.glasses === undefined)) {
    return { code: 0, message: 'warning: the server is older than this command, so whether the glasses showed it is not known' };
  }
  const later = kind === 'waiting' ? 'It is kept for a day, for when the app is opened.' : 'It is dropped in 5 minutes.';
  return {
    code: 4,
    message: `error: not shown: the glasses app is not open on this server. ${later} To reach the person now: ${IDENTITY.binaryName} alert "<text>"`,
  };
}

export async function runGlasses(options: GlassesCliOptions): Promise<void> {
  const text = options.text?.trim();
  if (!text) {
    console.error('Usage: hrdle glasses <text> [--kind waiting|info] [--choices "a,b"] [--session <id>]');
    process.exit(1);
  }

  // hrdle serves HTTPS on localhost (Tailscale cert for the hostname, not
  // localhost) — same TLS-skip pattern as notify.ts.
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

  const ports =
    options.port !== PRODUCTION_PORT ? [options.port] : [PRODUCTION_PORT, DEV_PORT];

  let target: ResolvedTarget;
  if (options.session) {
    target = { sessionId: options.session };
  } else {
    const resolved = await resolveOwnSession(ports);
    if ('error' in resolved) {
      console.error(resolved.error);
      process.exit(1);
    }
    target = resolved.target;
  }

  const body: Record<string, unknown> = {
    sessionId: target.sessionId,
    kind: options.kind,
    text,
  };
  if (target.blockId) body.blockId = target.blockId;
  if (options.choices && options.choices.length > 0) body.choices = options.choices;

  // One of the two ports usually has nothing behind it.
  const settled = await Promise.allSettled(ports.map((p) => postRelay(p, body)));
  const { code, message } = relayOutcome(
    settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : [])),
    options.kind,
  );
  if (message) console.error(message);
  if (code !== 0) process.exit(code);
}
