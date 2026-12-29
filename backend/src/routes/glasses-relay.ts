/**
 * `POST /api/glasses/relay` + `POST /api/glasses/relay/:id/dismiss`.
 *
 * Intentionally UNAUTHENTICATED (local trust, same pattern as /api/notify):
 * local agents post self-notes via `hrdle glasses`, which sends no token.
 * Defenses mirror notify: strict sessionId/id formats, bounded
 * store, per-session rate limit (the latter two enforced in the service).
 * `middleware/api-auth.ts` lists these paths as needing no password.
 */

import { Hono } from 'hono';
import { dismissRelayItem, glassesDeviceCount, postAgentRelay } from '../services/glasses-relay';
import { MAX_CHOICES } from '../services/pane-readers/shared';
import { PANE_ID_PATTERN } from '../../../shared/types';

// Same alphabet as SessionIdSchema / the notify flood guard.
// A Rex session id carries a colon (`session:<uuid>`).
const SESSION_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
// `peer:<peerId>:<their id>` is an item id here too, and the
// wearer's "later"/"close" is the only thing that can retire one - the machine
// that raised it keeps reporting it, correctly, because its pane is still
// blocked. Rejected on the colons, every dismissal of another machine's card
// returned 400 and the card came back on the next sweep, with nothing on the
// glasses able to shift it (measured 2026-08-18).
const ITEM_ID_RE = /^(peer:[A-Za-z0-9_-]{1,40}:)?[A-Za-z0-9-]{1,64}$/;
const MAX_TEXT_LEN = 4000; // pre-clamp; the service trims to one G2 page
const MAX_CHOICE_LEN = 200;

const glassesRelay = new Hono();

glassesRelay.post('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return c.json({ error: 'Invalid request body' }, 400);
  }

  const { sessionId, kind, text, choices, choiceDetails, blockId } = body;

  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    return c.json({ error: 'sessionId is required and must match [A-Za-z0-9._-]' }, 400);
  }
  if (kind !== 'waiting' && kind !== 'info') {
    return c.json({ error: 'kind must be "waiting" or "info"' }, 400);
  }
  if (typeof text !== 'string' || text.trim().length === 0 || text.length > MAX_TEXT_LEN) {
    return c.json({ error: `text is required (1..${MAX_TEXT_LEN} chars)` }, 400);
  }
  if (blockId !== undefined && (typeof blockId !== 'string' || !PANE_ID_PATTERN.test(blockId))) {
    return c.json({ error: 'blockId must look like "%N"' }, 400);
  }
  let detailList: string[] | undefined;
  if (choiceDetails !== undefined) {
    // Index-aligned with `choices`, so a mismatched length is not a shorter
    // list - it is every description against the wrong option.
    if (
      !Array.isArray(choices) ||
      !Array.isArray(choiceDetails) ||
      choiceDetails.length !== choices.length ||
      choiceDetails.some((x) => typeof x !== 'string' || x.length > MAX_CHOICE_LEN)
    ) {
      return c.json({ error: 'choiceDetails must be strings, one per choice' }, 400);
    }
    detailList = choiceDetails as string[];
  }
  let choiceList: string[] | undefined;
  if (choices !== undefined) {
    if (
      !Array.isArray(choices) ||
      choices.length > MAX_CHOICES ||
      choices.some((x) => typeof x !== 'string' || x.trim().length === 0 || x.length > MAX_CHOICE_LEN)
    ) {
      return c.json({ error: `choices must be up to ${MAX_CHOICES} non-empty strings` }, 400);
    }
    choiceList = choices as string[];
  }

  const result = postAgentRelay({
    sessionId,
    kind,
    text,
    blockId: blockId as string | undefined,
    choices: choiceList,
    choiceDetails: detailList,
  });
  if (result.error) {
    return c.json({ error: result.error, item: result.item }, result.status as 409 | 429);
  }
  // Stored is not shown: with no glasses here an info item expires unseen.
  return c.json({ ok: true, item: result.item, glasses: glassesDeviceCount() });
});

glassesRelay.post('/:id/dismiss', (c) => {
  const id = c.req.param('id');
  if (!ITEM_ID_RE.test(id)) {
    return c.json({ error: 'Invalid item id' }, 400);
  }
  const item = dismissRelayItem(id);
  if (!item) {
    return c.json({ error: 'Item not found' }, 404);
  }
  return c.json({ ok: true, item });
});

export { glassesRelay };
