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
    emit(status('working', undefined, 'opencode'));
    emit(status('idle', undefined, 'opencode'));
    await sleep(80);
    expect(posted.map((b) => b.hook_event_name)).toEqual(['Stop']);
  });

  test('a second idle while the first is held does not lose the Stop', async () => {
    const posted = watch();
    emit(status('working', undefined, 'opencode'));
    emit(status('idle', undefined, 'opencode'));
    emit(status('idle', undefined, 'opencode'));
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

  test("Codex's failed turn is a Stop, and the idle at the next prompt is not another", async () => {
    const posted = watch('codex');
    emit(status('working', undefined, 'codex'));
    emit(status('error', undefined, 'codex'));
    await sleep(80);
    emit(status('idle', undefined, 'codex'));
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

  test("any other agent's idle after working is a turn the person stopped", async () => {
    for (const [agent, app] of [['claude', 'claude-code'], ['pi', 'pi'], ['hermes', 'hermes'], ['sakana', 'sakana-code']]) {
      const posted = watch(agent);
      emit(status('working', undefined, app));
      emit(status('idle', undefined, app));
      await sleep(80);
      expect(posted).toEqual([]);
      for (const s of stops.splice(0)) s();
    }
  });

  test('another question with no work between is announced again, the same one is not', async () => {
    const posted = watch('claude');
    emit(status('blocked', 'answer: Which file?', 'claude-code'));
    await sleep(80);
    emit(status('blocked', 'answer: Which file?', 'claude-code'));
    await sleep(80);
    emit(status('blocked', 'approve Bash: rm -rf build', 'claude-code'));
    await sleep(80);
    expect(posted.map((b) => [b.hook_event_name, b.turn_summary])).toEqual([
      ['PostToolUse', 'answer: Which file?'],
      ['PostToolUse', 'approve Bash: rm -rf build'],
    ]);
  });

  test('a question whose words come after it was announced is still one question', async () => {
    const posted = watch('claude');
    emit(status('blocked', undefined, 'claude-code'));
    await sleep(80);
    emit(status('blocked', 'answer: Which file?', 'claude-code'));
    await sleep(80);
    expect(posted).toHaveLength(1);
  });
});

describe('after the connection to Rex comes back', () => {
  const restored: RexEvent = { type: 'connection_restored', payload: {} };

  function standsOn(records: Array<Record<string, unknown>>, delayMs = 0) {
    const call = spyOn(rexClient, 'blockCall').mockImplementation((async () => {
      if (delayMs) await sleep(delayMs);
      return { records };
    }) as never);
    stops.push(() => call.mockRestore());
  }

  test('a turn that ended while it was down is announced, with its words', async () => {
    const posted = watch('claude');
    emit(status('working', undefined, 'claude-code'));
    standsOn([{ app: 'claude-code', state: 'done', msg: 'Fixed the test', updated_at: '2' }]);
    emit(restored);
    await sleep(80);
    expect(posted.map((b) => [b.hook_event_name, b.turn_summary])).toEqual([['Stop', 'Fixed the test']]);
  });

  test("OpenCode's idle after the working seen before it went down is a Stop", async () => {
    const posted = watch('opencode');
    emit(status('working', undefined, 'opencode'));
    standsOn([
      { id: 'ses_1', app: 'opencode', state: 'working', updated_at: '1' },
      { app: 'opencode', state: 'idle', updated_at: '2' },
    ]);
    emit(restored);
    await sleep(80);
    expect(posted.map((b) => b.hook_event_name)).toEqual(['Stop']);
  });

  test('a pane that stands where it stood says nothing', async () => {
    const posted = watch('claude');
    emit(status('done', 'Fixed the test', 'claude-code'));
    await sleep(80);
    standsOn([{ app: 'claude-code', state: 'done', msg: 'Fixed the test', updated_at: '2' }]);
    emit(restored);
    await sleep(80);
    expect(posted).toHaveLength(1);
  });

  test('a pane never seen before is not guessed at', async () => {
    const posted = watch('claude');
    standsOn([{ app: 'claude-code', state: 'done', msg: 'Fixed the test', updated_at: '2' }]);
    emit(restored);
    await sleep(80);
    expect(posted).toEqual([]);
  });

  test('a read that a newer report overtook is dropped', async () => {
    const posted = watch('claude');
    emit(status('working', undefined, 'claude-code'));
    standsOn([{ app: 'claude-code', state: 'done', msg: 'Old', updated_at: '2' }], 20);
    emit(restored);
    emit(status('working', undefined, 'claude-code'));
    await sleep(100);
    expect(posted).toEqual([]);
  });
});

describe('a program that is not one of our agents', () => {
  const report = (state: string, extra: Record<string, unknown> = {}): RexEvent => ({
    type: 'block_event',
    name: 'program_status_changed',
    sessionId: 's1',
    blockId: 'b1',
    payload: { record: { state, app: 'kimi-code', effective_app: 'kimi-code', owner: { pid: 20, name: 'kimi' }, ...extra } },
  });
  function watchProgram(programStatus?: { app: string; status: string }, agent?: string) {
    const posted: HookBody[] = [];
    const list = spyOn(rexBackend, 'listSessions').mockResolvedValue([
      { id: 's1', name: 's1', blocks: [{ blockId: 'b1', path: '/w', programStatus, agent }] },
    ] as never);
    stops.push(() => list.mockRestore());
    stops.push(startRexTurnNotify(async (b) => void posted.push(b), 30));
    return posted;
  }
  const texts = (posted: HookBody[]) => posted.map((b) => [b.hook_event_name, b.turn_summary]);

  test('finishing is a Stop under its name, addressed to its pane and to no agent', async () => {
    const posted = watchProgram({ app: 'kimi-code', status: 'done' });
    emit(report('working'));
    emit(report('done', { msg: 'Fix the test\nsecond line' }));
    await sleep(80);
    expect(posted).toEqual([
      { hook_event_name: 'Stop', workspace_id: 's1', block_id: 'b1', cwd: '/w', turn_summary: 'kimi-code: Fix the test' },
    ]);
  });

  test('finishing is announced though the program has already exited', async () => {
    const posted = watchProgram();
    emit(report('done'));
    await sleep(80);
    expect(texts(posted)).toEqual([['Stop', 'kimi-code: finished']]);
  });

  test('an error is a Stop that says so', async () => {
    const posted = watchProgram();
    emit(report('error', { msg: 'rate limited' }));
    await sleep(80);
    expect(texts(posted)).toEqual([['Stop', 'kimi-code: failed - rate limited']]);
  });

  test('a question is announced while it stands, and not once it is gone', async () => {
    const standing = watchProgram({ app: 'kimi-code', status: 'blocked' });
    emit(report('blocked', { msg: 'Run this?' }));
    await sleep(80);
    expect(standing.map((b) => [b.hook_event_name, b.tool_name, b.turn_summary])).toEqual([
      ['PostToolUse', 'AskUserQuestion', 'kimi-code: Run this?'],
    ]);
    for (const s of stops.splice(0)) s();

    const gone = watchProgram();
    emit(report('blocked'));
    await sleep(80);
    expect(gone).toEqual([]);
  });

  test('idle after working is work the person stopped', async () => {
    const posted = watchProgram({ app: 'kimi-code', status: 'idle' });
    emit(report('working'));
    emit(report('idle'));
    await sleep(80);
    expect(posted).toEqual([]);
  });

  test("a subtask's record neither notifies nor hides the program's own", async () => {
    const posted = watchProgram({ app: 'kimi-code', status: 'done' });
    emit(report('working'));
    emit(report('done', { id: 'a1', app: undefined }));
    await sleep(80);
    expect(posted).toEqual([]);
    emit(report('done'));
    await sleep(80);
    expect(posted).toHaveLength(1);
  });

  test('each run that reports only its end is announced', async () => {
    const posted = watchProgram();
    emit(report('done'));
    await sleep(80);
    emit(report('done', { owner: { pid: 21, name: 'kimi' } }));
    await sleep(80);
    expect(posted).toHaveLength(2);
  });

  test('a program reporting from inside an agent\'s pane says nothing for the agent', async () => {
    const posted = watchProgram(undefined, 'claude');
    emit(report('done'));
    await sleep(80);
    expect(posted).toEqual([]);
  });
});
