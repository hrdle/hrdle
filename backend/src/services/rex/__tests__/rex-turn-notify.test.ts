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

function watch(agent = 'opencode', agentStatus?: string) {
  const posted: HookBody[] = [];
  const list = spyOn(rexBackend, 'listSessions').mockResolvedValue([
    { id: 's1', name: 's1', blocks: [{ blockId: 'b1', agent, agentStatus, path: '/w' }] },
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

  describe('Gemini, whose window title is its report', () => {
    const title = (text: string): RexEvent => ({
      type: 'block_event',
      name: 'title_changed',
      sessionId: 's1',
      blockId: 'b1',
      payload: { title: text.padEnd(80), owner: { pid: 1, name: 'node' } },
    });

    const working = title('✦  Working… (app)');
    const ready = title('◇  Ready (app)');
    const required = title('✋  Action Required (app)');
    const after = async (agentStatus: string, ...events: RexEvent[]) => {
      const posted = watch('gemini', agentStatus);
      for (const ev of events) emit(ev);
      await sleep(80);
      return posted.map((b) => b.hook_event_name);
    };

    test('a turn that ends is a Stop, and an approval a question', async () => {
      expect(await after('idle', ready, working, ready)).toEqual(['Stop']);
      expect(await after('blocked', working, required)).toEqual(['PostToolUse']);
    });

    test('a dialog under a title that says Ready is a question', async () => {
      expect(await after('blocked', working, ready)).toEqual(['PostToolUse']);
    });

    test('a command that has gone quiet is neither', async () => {
      expect(await after('working', working, required)).toEqual([]);
    });

    test("another agent's title is not its report", async () => {
      const posted = watch('claude');
      emit(title('✦  Working… (app)'));
      emit(title('◇  Ready (app)'));
      await sleep(80);
      expect(posted).toEqual([]);
    });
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
