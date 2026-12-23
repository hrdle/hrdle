import { describe, expect, test } from 'bun:test';
import { MuxClientMessageSchema } from '../../../../shared/types';

/**
 * Incoming /ws/mux control frames are validated by MuxClientMessageSchema and
 * SILENTLY DROPPED on failure (terminal-mux.ts). A field the schema doesn't
 * list is stripped (zod default). Three regressions this locks, all the same
 * shape - a sender doing its job and a schema quietly throwing the work away:
 *   - `pane-demands` must be a known variant, or per-client sizing reports
 *     never reach the server.
 *   - `zoom-pane.zoomed` must be in the schema, or the explicit zoom/unzoom
 *     intent is stripped and the server silently falls back to toggle.
 *   - `glasses-screen.app` must be in it, or every recorded frame loses the
 *     build that drew it - which is the one thing a recording is read days
 *     later to establish.
 *
 * The pattern is worth naming, since it has now cost three: adding a field to
 * the TypeScript interface is half the work, and the half that compiles.
 */
describe('MuxClientMessageSchema — pane-demands', () => {
  test('accepts pane-demands and keeps the demands', () => {
    const r = MuxClientMessageSchema.safeParse({
      type: 'pane-demands',
      sessionId: 's',
      demands: { '%1': { cols: 50, rows: 45 } },
    });
    expect(r.success).toBe(true);
    if (r.success && r.data.type === 'pane-demands') {
      expect(r.data.demands['%1']).toEqual({ cols: 50, rows: 45 });
    }
  });

  test('rejects a non-pane key', () => {
    const r = MuxClientMessageSchema.safeParse({
      type: 'pane-demands',
      sessionId: 's',
      demands: { notapane: { cols: 50, rows: 45 } },
    });
    expect(r.success).toBe(false);
  });

  test('rejects out-of-range dimensions', () => {
    const r = MuxClientMessageSchema.safeParse({
      type: 'pane-demands',
      sessionId: 's',
      demands: { '%1': { cols: 0, rows: 45 } },
    });
    expect(r.success).toBe(false);
  });

  test('caps the number of demanded panes', () => {
    const demands: Record<string, { cols: number; rows: number }> = {};
    for (let i = 0; i < 65; i++) demands[`%${i}`] = { cols: 80, rows: 24 };
    const r = MuxClientMessageSchema.safeParse({ type: 'pane-demands', sessionId: 's', demands });
    expect(r.success).toBe(false);
  });
});

describe('MuxClientMessageSchema — zoom-pane', () => {
  test('retains the explicit zoomed flag (not stripped)', () => {
    const r = MuxClientMessageSchema.safeParse({
      type: 'zoom-block',
      sessionId: 's',
      blockId: '%1',
      zoomed: true,
    });
    expect(r.success).toBe(true);
    if (r.success && r.data.type === 'zoom-block') {
      expect(r.data.zoomed).toBe(true);
    }
  });

  test('still valid without zoomed (toggle fallback)', () => {
    const r = MuxClientMessageSchema.safeParse({ type: 'zoom-block', sessionId: 's', blockId: '%1' });
    expect(r.success).toBe(true);
    if (r.success && r.data.type === 'zoom-block') {
      expect(r.data.zoomed).toBeUndefined();
    }
  });
});

describe('MuxClientMessageSchema — glasses-relay subscription', () => {
  test('accepts subscribe/unsubscribe-glasses-relay with no sessionId', () => {
    expect(MuxClientMessageSchema.safeParse({ type: 'subscribe-glasses-relay' }).success).toBe(true);
    expect(MuxClientMessageSchema.safeParse({ type: 'unsubscribe-glasses-relay' }).success).toBe(
      true,
    );
  });

  test('extra keys are stripped, unknown types rejected', () => {
    const r = MuxClientMessageSchema.safeParse({ type: 'subscribe-glasses-relay', sessionId: 's' });
    expect(r.success).toBe(true);
    if (r.success) expect('sessionId' in r.data).toBe(false);
    expect(MuxClientMessageSchema.safeParse({ type: 'glasses-relay' }).success).toBe(false);
  });
});

describe('MuxClientMessageSchema — per-pane conversation subscription', () => {
  test('keeps agentSessionId, which names which conversation of a workspace', () => {
    const r = MuxClientMessageSchema.safeParse({
      type: 'subscribe-conversation',
      sessionId: 'work',
      agentSessionId: 'aaaa-bbbb',
    });
    expect(r.success).toBe(true);
    if (r.success && r.data.type === 'subscribe-conversation') {
      expect(r.data.agentSessionId).toBe('aaaa-bbbb');
    }
  });

  test('unsubscribe carries it too, so one pane cannot close the other watcher', () => {
    const r = MuxClientMessageSchema.safeParse({
      type: 'unsubscribe-conversation',
      sessionId: 'work',
      agentSessionId: 'aaaa-bbbb',
    });
    expect(r.success).toBe(true);
    if (r.success && r.data.type === 'unsubscribe-conversation') {
      expect(r.data.agentSessionId).toBe('aaaa-bbbb');
    }
  });

  test('still valid without it: a single-agent workspace resolves by directory', () => {
    const r = MuxClientMessageSchema.safeParse({ type: 'subscribe-conversation', sessionId: 'work' });
    expect(r.success).toBe(true);
    if (r.success && r.data.type === 'subscribe-conversation') {
      expect(r.data.agentSessionId).toBeUndefined();
    }
  });
});

describe('the screen mirror carries the build that drew it', () => {
  const frame = (over: Record<string, unknown> = {}) => ({
    type: 'glasses-screen' as const,
    screen: { header: 'h', body: 'b', footer: 'f', mode: 'conversation', at: 1, ...over },
  });

  test('the app version survives the parse', () => {
    // It did not, for as long as the field existed. Zod strips what a schema
    // does not name and says nothing about it, so the app sent its version on
    // every frame and the server deleted every one of them before recording -
    // which came out on 2026-08-12, when a recording could not answer whether
    // the app on a face had been updated. That is the question the field is
    // for.
    const parsed = MuxClientMessageSchema.parse(frame({ app: '0.0.69', appCommit: 'c04ad69' }));
    expect(parsed).toMatchObject({ screen: { app: '0.0.69', appCommit: 'c04ad69' } });
  });

  test('an older app that sends neither still parses', () => {
    expect(MuxClientMessageSchema.parse(frame())).toMatchObject({ screen: { mode: 'conversation' } });
  });
});

describe('MuxClientMessageSchema - cover', () => {
  const cover = { edge: 'bottom', rows: 15, over: 13, col0: 0, col1: 50 };

  test('keeps the rows a cover takes over the panes, on both messages that carry one', () => {
    const entries = [{ paneA: '%1', paneB: '%2', dir: 'h', ratio: 0.5 }];
    expect(MuxClientMessageSchema.parse({ type: 'resize', sessionId: 's', cols: 157, rows: 39, cover })).toMatchObject({ cover });
    expect(MuxClientMessageSchema.parse({ type: 'set-split-ratios', sessionId: 's', entries, cover })).toMatchObject({ cover });
  });

  test('a cover without them still parses', () => {
    const { over: _, ...older } = cover;
    expect(MuxClientMessageSchema.parse({ type: 'resize', sessionId: 's', cols: 157, rows: 39, cover: older })).toMatchObject({ cover: older });
  });
});
