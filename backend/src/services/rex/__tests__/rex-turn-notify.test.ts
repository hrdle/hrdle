import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { rexBackend } from '../../backend/rex';
import { rexClient, type RexEvent } from '../rex-client';
import { type HookBody, startRexTurnNotify } from '../rex-turn-notify';

const emit = (ev: RexEvent) => (rexClient as unknown as { emit(ev: RexEvent): void }).emit(ev);
const status = (state: string, msg?: string, app?: string): RexEvent => ({
  type: 'block_event',
  name: 'program_status_changed',
  sessionId: 's1',
  blockId: 'b1',
  payload: { record: { app, state, msg } },
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const stops: Array<() => void> = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
});

function watch(agent = 'opencode') {
  const posted: HookBody[] = [];
  const list = spyOn(rexBackend, 'listSessions').mockResolvedValue([
    { id: 's1', name: 's1', blocks: [{ blockId: 'b1', agent, path: '/w' }] },
  ] as never);
  stops.push(() => list.mockRestore());
  stops.push(startRexTurnNotify(async (b) => void posted.push(b), 30));
  return posted;
}

describe('startRexTurnNotify', () => {
  test("OpenCode's idle after working is a Stop", async () => {
    const posted = watch();
    emit(status('working'));
    emit(status('idle'));
    await sleep(80);
    expect(posted.map((b) => b.hook_event_name)).toEqual(['Stop']);
  });

  test('a second idle while the first is held does not lose the Stop', async () => {
    const posted = watch();
    emit(status('working'));
    emit(status('idle'));
    emit(status('idle'));
    await sleep(80);
    expect(posted.map((b) => b.hook_event_name)).toEqual(['Stop']);
  });

  test("Sakana's failed turn is a Stop", async () => {
    const posted = watch('sakana');
    emit(status('working', undefined, 'sakana-code'));
    emit(status('error', undefined, 'sakana-code'));
    await sleep(80);
    expect(posted.map((b) => b.hook_event_name)).toEqual(['Stop']);
  });

  test("Antigravity's idle after working is a turn the person stopped, its error one that failed", async () => {
    const posted = watch('antigravity');
    emit(status('working', undefined, 'antigravity'));
    emit(status('idle', undefined, 'antigravity'));
    await sleep(80);
    expect(posted).toEqual([]);
    emit(status('working', undefined, 'antigravity'));
    emit(status('error', 'Error 400', 'antigravity'));
    await sleep(80);
    expect(posted.map((b) => [b.hook_event_name, b.turn_summary])).toEqual([['Stop', 'Error 400']]);
  });

  test('the summary that follows the state rides on the same notification', async () => {
    const posted = watch('claude');
    emit(status('working'));
    emit(status('done'));
    emit(status('done', 'Fixed the test'));
    await sleep(80);
    expect(posted).toHaveLength(1);
    expect(posted[0].turn_summary).toBe('Fixed the test');
  });
});
