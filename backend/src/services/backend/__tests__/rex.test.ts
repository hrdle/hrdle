import { describe, expect, test } from 'bun:test';
import type { RexClient, RexEvent } from '../../rex/rex-client';
import { agentSessionIdOf, agentStatusOf, askingOf, currentStatus, panePath, RexBackend, type SessionView, windowAreas, windowBlocks } from '../rex';
import { BackendError } from '../types';

/**
 * A Rex server held in memory: sessions with their views, and per block what
 * `process`, `program_status` and `program_resume_records` answer. Every call
 * is recorded, so a test can say what was sent as well as what came back.
 */
interface FakeBlock {
  process?: unknown;
  status?: unknown[];
  resume?: unknown[];
  content?: string;
  rows?: number;
}

function fakeRex(sessions: Array<{ session_id: string; label: string; view: Omit<SessionView, 'session_id' | 'label'> }>, blocks: Record<string, FakeBlock> = {}) {
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  const listeners = new Set<(ev: RexEvent) => void>();
  const answers: Record<string, (payload: Record<string, unknown>) => unknown> = {
    'server.version': () => ({ rex_version: '1.0.1', api_revision: 31 }),
    'session.list': () => ({ sessions: sessions.map(({ session_id, label }) => ({ session_id, label })) }),
    'session.view': (p) => {
      const s = sessions.find((x) => x.session_id === p.session_id);
      if (!s) throw new Error('no session');
      return { session_id: s.session_id, label: s.label, ...s.view };
    },
    'session.create': () => ({ session_id: 'new-session', initial_windows: [{ block_ids: ['block:root'] }] }),
  };
  const blockAnswer = (blockId: string, method: string): unknown => {
    const b = blocks[blockId] ?? {};
    if (method === 'process') return b.process ?? {};
    if (method === 'program_status') return { records: b.status ?? [] };
    if (method === 'program_resume_records') return { records: b.resume ?? [] };
    if (method === 'format') return { content: b.content ?? '' };
    if (method === 'size') return { rows: b.rows ?? 24 };
    return {};
  };
  const client = {
    async call(method: string, payload: Record<string, unknown> = {}) {
      calls.push({ method, payload });
      if (method === 'block.method') return blockAnswer(payload.block_id as string, payload.method as string);
      return answers[method]?.(payload) ?? {};
    },
    blockCall(sessionId: string, blockId: string, method: string, args: Record<string, unknown> = {}) {
      return client.call('block.method', { session_id: sessionId, block_id: blockId, method, args });
    },
    onEvent(l: (ev: RexEvent) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return {
    client: client as unknown as RexClient,
    calls,
    emit: (ev: RexEvent) => {
      for (const l of listeners) l(ev);
    },
    writes: () => calls.filter((c) => c.method === 'block.method' && (c.payload.method as string) === 'write').map((c) => (c.payload.args as { data: string }).data),
  };
}

const claudeBlock = (state: string, pid = 0): FakeBlock => ({
  process: { foreground: { name: 'claude', cwd: '/home/me/app', pid } },
  status: [{ state, app: 'claude-code', updated_at: '2026-12-06T00:00:01Z', owner: pid ? { pid } : undefined }],
});
const shellBlock: FakeBlock = { process: { foreground: { name: 'zsh', cwd: '/home/me' } } };

const oneWindow = (blocks: string[], focused = blocks[0]) => ({
  active_window_id: 'w1',
  windows: [
    {
      window_id: 'w1',
      focused_block_id: focused,
      layers: [
        {
          kind: 'tiled',
          layout:
            blocks.length === 1
              ? { block_id: blocks[0] }
              : { split: { direction: 'horizontal' as const, before: { block_id: blocks[0] }, after: { block_id: blocks[1] } } },
        },
      ],
    },
  ],
});

describe('windowBlocks', () => {
  test('walks a split tree before-then-after', () => {
    expect(
      windowBlocks({
        window_id: 'w',
        layers: [
          {
            layout: {
              split: {
                before: { block_id: 'a' },
                after: { split: { before: { block_id: 'b' }, after: { block_id: 'c' } } },
              },
            },
          },
        ],
      }),
    ).toEqual(['a', 'b', 'c']);
  });

  test('a floating layer with no layout still contributes its blocks', () => {
    expect(
      windowBlocks({
        window_id: 'w',
        layers: [{ layout: { block_id: 'a' } }, { kind: 'floating', blocks: [{ block_id: 'f' }] }],
      }),
    ).toEqual(['a', 'f']);
  });
});

describe('windowAreas', () => {
  test('a split tree becomes each block\'s place in the window', () => {
    const areas = windowAreas({
      window_id: 'w',
      layers: [
        {
          kind: 'tiled',
          layout: {
            split: {
              direction: 'horizontal',
              ratio: 0.6,
              before: { block_id: 'a' },
              after: { split: { direction: 'vertical', before: { block_id: 'b' }, after: { block_id: 'c' } } },
            },
          },
        },
      ],
    });
    expect(Object.fromEntries(areas)).toEqual({
      a: { x: 0, y: 0, w: 0.6, h: 1 },
      b: { x: 0.6, y: 0, w: 0.4, h: 0.5 },
      c: { x: 0.6, y: 0.5, w: 0.4, h: 0.5 },
    });
  });

  test('a window with one tiled block is not split, whatever floats over it', () => {
    expect(
      windowAreas({
        window_id: 'w',
        layers: [
          { kind: 'tiled', layout: { block_id: 'a' } },
          { kind: 'floating', layout: { block_id: 'f' }, blocks: [{ block_id: 'f' }] },
        ],
      }).size,
    ).toBe(0);
  });
});

describe('askingOf', () => {
  test('only a blocked report says what is asked', () => {
    expect(askingOf('codex', { state: 'blocked', msg: 'Run **this**?' })).toBe('Run this?');
    expect(askingOf('codex', { state: 'done', msg: 'Finished' })).toBeUndefined();
    expect(askingOf('codex', { state: 'blocked' })).toBeUndefined();
    expect(askingOf(undefined, { state: 'blocked', msg: 'Continue?' })).toBeUndefined();
  });

  test('what Claude Code opens its line with is left to the state, for Claude alone', () => {
    expect(askingOf('claude', { state: 'blocked', msg: 'answer: Which color? (red · blue)' })).toBe('Which color? (red · blue)');
    expect(askingOf('claude', { state: 'blocked', msg: 'approve Bash: touch a.txt' })).toBe('Bash: touch a.txt');
    expect(askingOf('claude', { state: 'blocked', msg: 'approve Bash: ls *.ts *.tsx || exit 1' })).toBe('Bash: ls *.ts *.tsx || exit 1');
    expect(askingOf('codex', { state: 'blocked', msg: 'approve Bash: touch a.txt' })).toBe('approve Bash: touch a.txt');
  });
});

describe('status records', () => {
  test('the most recently updated record describes the pane', () => {
    expect(
      currentStatus([
        { state: 'idle', updated_at: '2026-12-06T00:00:01Z' },
        { state: 'working', updated_at: '2026-12-06T00:00:09Z' },
        { state: 'done', updated_at: '2026-12-06T00:00:05Z' },
      ])?.state,
    ).toBe('working');
  });

  test('a state outside the known four is unknown, and no record is nothing', () => {
    expect(agentStatusOf({ state: 'blocked' })).toBe('blocked');
    expect(agentStatusOf({ state: 'thinking' })).toBe('unknown');
    expect(agentStatusOf(undefined)).toBeUndefined();
  });
});

describe('agentSessionIdOf', () => {
  test("claude's id comes from the file it keeps per process", () => {
    expect(agentSessionIdOf('claude', { owner: { pid: 42 } }, [], (pid) => (pid === 42 ? 'conv-1' : null))).toBe('conv-1');
  });

  test("opencode's status carries its session id", () => {
    expect(agentSessionIdOf('opencode', { id: 'ses_abc' }, [])).toBe('ses_abc');
  });

  test('otherwise the chosen resume record names it', () => {
    const resume = [
      { program: 'codex', command: ['codex', 'resume', 'old'] },
      { program: 'codex', command: ['codex', 'resume', 'mine'], chosen: true },
    ];
    expect(agentSessionIdOf('codex', undefined, resume)).toBe('mine');
  });

  test("a resume record for a different program is not this agent's", () => {
    expect(agentSessionIdOf('grok', undefined, [{ program: 'codex', command: ['codex', 'resume', 'x'] }])).toBeUndefined();
  });
});

describe('panePath', () => {
  const codex = { name: 'codex', pid: 7 };

  test('the foreground process comes first', () => {
    expect(panePath({ foreground: { ...codex, cwd: '/live' } }, [{ owner: { pid: 7 }, cwd: '/recorded' }])).toBe('/live');
  });

  test('a process with no readable directory is placed by its own resume record, before its shell', () => {
    const proc = { foreground: codex, child: { name: 'zsh', pid: 1, cwd: '/shell' } };
    expect(panePath(proc, [{ owner: { pid: 7 }, cwd: '/recorded', chosen: true }])).toBe('/recorded');
  });

  test("another process's record says nothing about this one", () => {
    const proc = { foreground: codex, child: { name: 'zsh', pid: 1, cwd: '/shell' } };
    expect(panePath(proc, [{ owner: { pid: 6 }, cwd: '/before', chosen: true }])).toBe('/shell');
    expect(panePath({ foreground: codex }, [{ owner: { pid: 6 }, cwd: '/before', chosen: true }])).toBe('');
  });

  test('nothing known is empty', () => {
    expect(panePath(null, [])).toBe('');
  });
});

describe('RexBackend with a pane whose directory cannot be read', () => {
  const codexBlock = (resume: unknown[] = []): FakeBlock => ({
    process: { child: { name: 'codex', pid: 7 }, foreground: { name: 'codex', pid: 7 } },
    status: [{ state: 'idle', app: 'codex', updated_at: '2026-12-06T00:00:01Z', owner: { pid: 7 } }],
    resume,
  });
  const record = { program: 'codex', cwd: '/home/me/other', command: ['codex', 'resume', 'x'], chosen: true, owner: { pid: 7 } };
  const id = 'session:1';

  test('a focused Codex gives the session the directory its resume record names', async () => {
    const rex = fakeRex([{ session_id: id, label: 'app', view: oneWindow(['block:a', 'block:b'], 'block:b') }], {
      'block:a': claudeBlock('idle'),
      'block:b': codexBlock([record]),
    });
    const backend = new RexBackend(rex.client);
    const [s] = await backend.listSessions();
    expect(s.currentPath).toBe('/home/me/other');
    expect(s.blocks?.map((b) => b.path)).toEqual(['/home/me/app', '/home/me/other']);
    expect(await backend.paneDetails(backend.paneRefIn(id, 'block:b'))).toEqual({ cwd: '/home/me/other' });
  });

  test('without a record it takes the directory of the pane beside it', async () => {
    const rex = fakeRex([{ session_id: id, label: 'app', view: oneWindow(['block:a', 'block:b'], 'block:b') }], {
      'block:a': claudeBlock('idle'),
      'block:b': codexBlock(),
    });
    const [s] = await new RexBackend(rex.client).listSessions();
    expect(s.currentPath).toBe('/home/me/app');
    expect(s.blocks?.map((b) => b.path)).toEqual(['/home/me/app', '/home/me/app']);
  });

  test('alone and without a record, the session has no directory rather than an empty one', async () => {
    const rex = fakeRex([{ session_id: id, label: 'app', view: oneWindow(['block:b']) }], { 'block:b': codexBlock() });
    const backend = new RexBackend(rex.client);
    const [s] = await backend.listSessions();
    expect(s.currentPath).toBeUndefined();
    expect(await backend.paneDetails(backend.paneRefIn(id, 'block:b'))).toEqual({ cwd: undefined });
  });
});

describe('RexBackend.listSessions', () => {
  test('a session is described by its focused agent pane', async () => {
    const rex = fakeRex([{ session_id: '01a248f1-9ff3-7df0-839f-227155234431', label: 'app', view: oneWindow(['block:a', 'block:b'], 'block:b') }], {
      'block:a': shellBlock,
      'block:b': claudeBlock('working'),
    });
    const [s] = await new RexBackend(rex.client).listSessions();
    expect(s.id).toBe('01a248f1-9ff3-7df0-839f-227155234431');
    expect(s.name).toBe('app');
    expect(s.agent).toBe('claude');
    expect(s.agentStatus).toBe('working');
    expect(s.currentPath).toBe('/home/me/app');
    expect(s.createdAt).toBe('2026-12-06T01:22:04.403Z');
    expect(s.blocks?.map((p) => [p.blockId, p.command, p.isActive])).toEqual([
      ['block:a', 'zsh', false],
      ['block:b', 'claude', true],
    ]);
    expect(s.windows).toBeUndefined();
  });

  test('any blocked pane makes the session blocked, even when another agent pane is focused', async () => {
    const rex = fakeRex([{ session_id: 's1', label: 'app', view: oneWindow(['block:a', 'block:b'], 'block:a') }], {
      'block:a': claudeBlock('working'),
      'block:b': claudeBlock('blocked'),
    });
    const [s] = await new RexBackend(rex.client).listSessions();
    expect(s.agentStatus).toBe('blocked');
  });

  describe('a program that is not one of our agents', () => {
    const kimi = (state: string): FakeBlock => ({
      process: { foreground: { name: 'kimi', cwd: '/home/me/app', pid: 20 }, child: { name: 'zsh', pid: 10 }, ancestors: [{ pid: 10 }] },
      status: [{ state, app: 'kimi-code', effective_app: 'kimi-code', updated_at: '2026-12-06T00:00:01Z', owner: { pid: 20 } }],
    });
    const listed = async (blocks: Record<string, FakeBlock>) => {
      const rex = fakeRex([{ session_id: 's1', label: 'app', view: oneWindow(Object.keys(blocks)) }], blocks);
      return (await new RexBackend(rex.client).listSessions())[0];
    };

    test('has a status of its own, and neither an agent nor an agent status', async () => {
      const s = await listed({ 'block:a': kimi('working') });
      expect(s.programStatus).toEqual({ app: 'kimi-code', status: 'working' });
      expect(s.blocks?.[0].programStatus).toEqual({ app: 'kimi-code', status: 'working' });
      expect([s.agent, s.agentStatus, s.blocks?.[0].agent, s.blocks?.[0].agentStatus]).toEqual([undefined, undefined, undefined, undefined]);
      expect(s.currentCommand).toBe('kimi');
    });

    test('a finish is dated by its report, for an agent and a program alike', async () => {
      const s = await listed({ 'block:a': kimi('done'), 'block:b': claudeBlock('done'), 'block:c': claudeBlock('working') });
      expect(s.blocks?.map((p) => p.finishedAt)).toEqual([Date.parse('2026-12-06T00:00:01Z'), expect.any(Number), undefined]);
    });

    test('the session is known by the one that most needs a person', async () => {
      const s = await listed({ 'block:a': kimi('done'), 'block:b': kimi('blocked') });
      expect(s.programStatus?.status).toBe('blocked');
    });

    test("does not speak for a session that has an agent, nor touch the agent's status", async () => {
      const s = await listed({ 'block:a': kimi('blocked'), 'block:b': claudeBlock('working') });
      expect([s.agent, s.agentStatus, s.programStatus]).toEqual(['claude', 'working', undefined]);
      expect(s.blocks?.[1].programStatus).toBeUndefined();
    });
  });

  test('tabs are listed only past one, numbered when Rex named them itself', async () => {
    const rex = fakeRex(
      [
        {
          session_id: 's1',
          label: 'app',
          view: {
            active_window_id: 'w2',
            windows: [
              { window_id: 'w1', label: 'Window 0a1b2c3d', layers: [{ layout: { block_id: 'block:a' } }] },
              { window_id: 'w2', label: 'logs', focused_block_id: 'block:b', layers: [{ layout: { block_id: 'block:b' } }] },
            ],
          },
        },
      ],
      { 'block:a': claudeBlock('idle'), 'block:b': shellBlock },
    );
    const [s] = await new RexBackend(rex.client).listSessions();
    expect(s.windows).toEqual([
      { id: 'w1', label: '1', blockCount: 1, active: false },
      { id: 'w2', label: 'logs', blockCount: 1, active: true },
    ]);
    expect(s.activeWindowId).toBe('w2');
    // The agent in another tab is not what this session shows.
    expect(s.agent).toBeUndefined();
    expect(s.currentCommand).toBe('zsh');
  });

  test('a pane whose calls fail is still listed, as a plain pane', async () => {
    const rex = fakeRex([{ session_id: 's1', label: 'app', view: oneWindow(['block:a']) }]);
    const client = rex.client as unknown as { call: (m: string, p?: Record<string, unknown>) => Promise<unknown> };
    const real = client.call;
    client.call = async (m, p) => {
      if (m === 'block.method') throw new Error('block gone');
      return real(m, p);
    };
    const [s] = await new RexBackend(rex.client).listSessions();
    expect(s.blocks).toEqual([
      expect.objectContaining({ blockId: 'block:a', command: '', agent: undefined }),
    ]);
  });

  test('the list is cached briefly and shared by concurrent callers', async () => {
    const rex = fakeRex([{ session_id: 's1', label: 'app', view: oneWindow(['block:a']) }]);
    const backend = new RexBackend(rex.client);
    await Promise.all([backend.listSessions(), backend.listSessions()]);
    await backend.listSessions();
    expect(rex.calls.filter((c) => c.method === 'session.list')).toHaveLength(1);
    backend.invalidate();
    await backend.listSessions();
    expect(rex.calls.filter((c) => c.method === 'session.list')).toHaveLength(2);
  });
});

describe('RexBackend addressing', () => {
  const twoNamed = () =>
    fakeRex([
      { session_id: 's1', label: 'dup', view: oneWindow(['block:a']) },
      { session_id: 's2', label: 'dup', view: oneWindow(['block:b']) },
      { session_id: 's3', label: 'solo', view: oneWindow(['block:c']) },
    ]);

  test('an id resolves, a unique label resolves, a shared label does not', async () => {
    const backend = new RexBackend(twoNamed().client);
    expect(await backend.addressStatus('s1')).toBe('ok');
    expect(await backend.addressStatus('solo')).toBe('ok');
    expect(await backend.addressStatus('dup')).toBe('ambiguous');
    expect(await backend.addressStatus('nope')).toBe('missing');
    expect(await backend.paneRef('solo', 'block:c')).toBe((await backend.paneRef('s3', 'block:c')) as string);
    expect(await backend.paneRef('dup', 'block:a')).toBeNull();
  });

  test('a rename of an unknown session is not_found', async () => {
    const backend = new RexBackend(twoNamed().client);
    const err = await backend.renameSession('nope', 'x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BackendError);
  });

  test('moving to an index places the session before whichever other session holds it', async () => {
    const rex = twoNamed();
    const backend = new RexBackend(rex.client);
    await backend.moveSession('s3', 0);
    expect(rex.calls.at(-1)).toEqual({ method: 'session.move', payload: { session_id: 's3', before_session_id: 's1' } });
    await backend.moveSession('s1', 5);
    expect(rex.calls.at(-1)).toEqual({ method: 'session.move', payload: { session_id: 's1' } });
  });
});

describe('RexBackend.createSession', () => {
  test('types the agent command into a shell rather than running it as the program', async () => {
    const rex = fakeRex([]);
    const backend = new RexBackend(rex.client);
    const res = await backend.createSession('app', '/home/me/app', backend.agentCommand('codex'));
    expect(res).toEqual({ sessionId: 'new-session', rootPaneId: 'block:root' });
    expect(rex.calls.at(-1)?.payload).toEqual({
      label: 'app',
      initial_windows: [
        {
          layout: {
            block: {
              flavor: 'com.superlogical.terminal.shell',
              options: { cwd: '/home/me/app', initial_input: 'command codex --no-daemon\r' },
            },
          },
        },
      ],
    });
  });

  test('agent commands skip aliases, and a resume keeps the flags', () => {
    const backend = new RexBackend(fakeRex([]).client);
    expect(backend.agentCommand('pi')).toBe('command pi');
    expect(backend.agentCommand('codex', 'thr')).toBe("command codex --no-daemon resume 'thr'");
    expect(backend.agentCommand('claude', 'abc')).toBe("command claude -r 'abc'");
  });
});

describe('RexBackend.read', () => {
  const content = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');

  test('visible is the last screen of rows', async () => {
    const rex = fakeRex([], { 'block:a': { content: `${content}\n`, rows: 5 } });
    const backend = new RexBackend(rex.client);
    expect(await backend.read('s1|block:a', 'visible')).toBe('line 26\nline 27\nline 28\nline 29\nline 30');
    expect(await backend.read('s1|block:a', 'visible', { lines: 2 })).toBe('line 29\nline 30');
  });

  test('recent takes as many lines as asked, all of them by default', async () => {
    const rex = fakeRex([], { 'block:a': { content: content.replace(/\n/g, '\r\n'), rows: 5 } });
    const backend = new RexBackend(rex.client);
    expect(await backend.read('s1|block:a', 'recent', { lines: 3 })).toBe('line 28\nline 29\nline 30');
    expect((await backend.read('s1|block:a', 'recent'))?.split('\n')).toHaveLength(30);
  });

  test('asks for escapes only when ansi is wanted', async () => {
    const rex = fakeRex([], { 'block:a': { content: 'x' } });
    const backend = new RexBackend(rex.client);
    await backend.read('s1|block:a', 'recent_unwrapped', { ansi: true });
    expect(rex.calls.find((c) => c.payload.method === 'format')?.payload.args).toEqual({ format: 'vt', trim: false, unwrap: true, max_bytes: 983040 });
  });

  test('a bad ref reads nothing', async () => {
    expect(await new RexBackend(fakeRex([]).client).read('nonsense', 'visible')).toBeNull();
  });
});

describe('RexBackend input', () => {
  test('keys go one write each, and an unknown key is refused before any is sent', async () => {
    const rex = fakeRex([]);
    const backend = new RexBackend(rex.client);
    await backend.sendKeys('s1|block:a', ['esc', 'enter']);
    expect(rex.writes()).toEqual(['\x1b', '\r']);
    const err = await backend.sendKeys('s1|block:a', ['enter', 'not-a-key']).catch((e: unknown) => e);
    expect((err as BackendError).code).toBe('bad_request');
  });

  test('a prompt is pasted, then submitted in a separate write', async () => {
    const rex = fakeRex([{ session_id: 's1', label: 'app', view: oneWindow(['block:a']) }], { 'block:a': claudeBlock('idle') });
    const backend = new RexBackend(rex.client);
    expect(await backend.prompt('s1', 'block:a', 'fix it')).toBe('ok');
    expect(rex.writes()).toEqual(['\x1b[200~fix it\x1b[201~', '\r']);
  });

  test('images are pasted first and the text follows them after a space', async () => {
    const rex = fakeRex([{ session_id: 's1', label: 'app', view: oneWindow(['block:a']) }], { 'block:a': claudeBlock('idle') });
    const backend = new RexBackend(rex.client);
    await backend.prompt('s1', 'block:a', 'look', ['/tmp/a.png']);
    expect(rex.writes()).toEqual(['\x1b[200~/tmp/a.png\x1b[201~', '\x1b[200~ look\x1b[201~', '\r']);
  });

  test('a prompt is not typed over a question, nor into a pane with no agent', async () => {
    const rex = fakeRex([{ session_id: 's1', label: 'app', view: oneWindow(['block:a', 'block:b']) }], {
      'block:a': claudeBlock('blocked'),
      'block:b': shellBlock,
    });
    const backend = new RexBackend(rex.client);
    const err = await backend.prompt('s1', 'block:a', 'x').catch((e: unknown) => e);
    expect((err as BackendError).code).toBe('agent_blocked');
    expect(await backend.prompt('s1', 'block:b', 'x')).toBe('no-agent');
    expect(await backend.prompt('s1', 'block:z', 'x')).toBe('missing');
    expect(rex.writes()).toEqual([]);
  });
});

describe('RexBackend.onPanesChanged', () => {
  test('a burst of relevant events is one notification; unrelated events are none', async () => {
    const rex = fakeRex([]);
    const backend = new RexBackend(rex.client);
    let n = 0;
    const off = backend.onPanesChanged(() => n++);
    rex.emit({ type: 'block_created', payload: {} });
    rex.emit({ type: 'block_event', name: 'program_status_changed', payload: {} });
    rex.emit({ type: 'session_label_changed', payload: {} });
    rex.emit({ type: 'block_event', name: 'cursor_moved', payload: {} });
    await new Promise((r) => setTimeout(r, 250));
    expect(n).toBe(1);
    rex.emit({ type: 'block_event', name: 'cursor_moved', payload: {} });
    rex.emit({ type: 'something_else', payload: {} });
    await new Promise((r) => setTimeout(r, 250));
    expect(n).toBe(1);
    off();
    rex.emit({ type: 'block_created', payload: {} });
    await new Promise((r) => setTimeout(r, 250));
    expect(n).toBe(1);
  });

  test('a relevant event drops the cached list at once', async () => {
    const rex = fakeRex([{ session_id: 's1', label: 'app', view: oneWindow(['block:a']) }]);
    const backend = new RexBackend(rex.client);
    const off = backend.onPanesChanged(() => {});
    await backend.listSessions();
    rex.emit({ type: 'session_destroyed', payload: {} });
    await backend.listSessions();
    expect(rex.calls.filter((c) => c.method === 'session.list')).toHaveLength(2);
    off();
  });
});

describe('Sakana Code asking to trust a directory', () => {
  const asking = 'Sakana Code may behave in ways you do not intend.\nTrust the contents of /home/me/app? [y/N]';
  const pane = async (block: FakeBlock) => {
    const rex = fakeRex([{ session_id: 's1', label: 'app', view: oneWindow(['block:a']) }], { 'block:a': block });
    return (await new RexBackend(rex.client).listSessions())[0]?.blocks?.[0];
  };
  const sakana = (pid: number) => ({ foreground: { name: 'sakana', cwd: '/home/me/app', pid } });
  const idle = { state: 'idle', app: 'sakana-code', updated_at: '2026-12-15T00:00:01Z', owner: { pid: 1 } };

  test('waits on the person before it has reported anything', async () => {
    expect(await pane({ process: sakana(2), content: asking })).toMatchObject({ agent: 'sakana', agentStatus: 'blocked', path: '/home/me/app' });
  });

  test('the state an earlier run left in the block is not its own', async () => {
    expect(await pane({ process: sakana(2), status: [idle], content: asking })).toMatchObject({ agentStatus: 'blocked' });
  });

  test('once it reports for itself the screen is not asked', async () => {
    expect(await pane({ process: sakana(1), status: [idle], content: asking })).toMatchObject({ agent: 'sakana', agentStatus: 'idle' });
    expect((await pane({ process: sakana(2), content: 'starting' }))?.agent).toBeUndefined();
  });
});

describe('Antigravity CLI', () => {
  const ID = '593fca65-3fa1-49b3-8d55-9043701f6ad9';
  const status = (pid: number) => ({ state: 'idle', app: 'antigravity', updated_at: '2026-12-16T00:00:01Z', owner: { pid } });
  const resume = (pid: number, id = ID) => ({ program: 'agy', command: ['agy', '--conversation', id], chosen: true, owner: { pid } });
  const agy = { foreground: { name: 'agy', cwd: '/home/me/app', pid: 5 } };
  const rexWith = (block: FakeBlock) =>
    fakeRex([{ session_id: 's1', label: 'app', view: oneWindow(['block:a']) }], { 'block:a': block });
  const pane = async (block: FakeBlock) => (await new RexBackend(rexWith(block).client).listSessions())[0]?.blocks?.[0];

  test('is the pane while the process that reported runs', async () => {
    expect(await pane({ process: agy, status: [status(5)], resume: [resume(5)] })).toMatchObject({
      agent: 'antigravity',
      agentSessionId: ID,
      agentStatus: 'idle',
      path: '/home/me/app',
    });
    const child = { foreground: { name: 'less', pid: 9 }, ancestors: [{ pid: 5 }, { pid: 1 }] };
    expect(await pane({ process: child, status: [status(5)] })).toMatchObject({ agent: 'antigravity' });
  });

  test('is not the pane once it has quit, though its last report stays', async () => {
    const left = await pane({ process: { foreground: { name: 'zsh', pid: 1 } }, status: [status(5)], resume: [resume(5)] });
    expect(left?.agent).toBeUndefined();
    expect(left?.agentStatus).toBeUndefined();
  });

  test('the conversation an earlier run left in the pane is not its own', async () => {
    expect((await pane({ process: agy, status: [status(5)], resume: [resume(4)] }))?.agentSessionId).toBeUndefined();
  });

  test('a rating it asks for is skipped ahead of a prompt', async () => {
    const asked = "How's the CLI experience so far? Help us improve:\n  [1] Good  [0] Skip";
    const rex = rexWith({ process: agy, status: [status(5)], content: asked });
    await new RexBackend(rex.client).prompt('s1', 'block:a', 'go on');
    expect(rex.writes()).toEqual(['0', '\x1b[200~go on\x1b[201~', '\r']);
  });
});
