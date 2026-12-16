import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AntigravityService, AntigravitySessionStore, parseAntigravityTail } from '../antigravity';
import { ANTIGRAVITY_BUILTINS, antigravitySlashCommands } from '../antigravity-commands';
import { AntigravityHistoryService, mediaFromDisk, parseAntigravitySession } from '../antigravity-history';
import { errorStepText, promptText, readSteps } from '../antigravity-transcript';
import { usageTurnsFromTranscript } from '../antigravity-usage';

const root = mkdtempSync(join(tmpdir(), 'antigravity-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// Steps as Antigravity CLI 1.5.31 writes them.
const ID = '593fca65-3fa1-49b3-8d55-9043701f6ad9';
const CHILD = '1e1d3a3c-7c17-44df-bb4f-b2360a687fcf';
const AT = '2026-12-16T04:15:25Z';
const user = (step_index: number, text: string, more = {}) => ({
  step_index,
  source: 'USER_EXPLICIT',
  type: 'USER_INPUT',
  status: 'DONE',
  created_at: AT,
  content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-16T13:15:25+09:00.\n</ADDITIONAL_METADATA>`,
  ...more,
});
const model = (step_index: number, content: string, more = {}) => ({
  step_index,
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  status: 'DONE',
  created_at: AT,
  model: 'gemini-3.1-pro-low',
  input_tokens: 50_700,
  cache_read_tokens: 500,
  output_tokens: 53,
  content,
  ...more,
});
/** Every argument is a JSON text of its own. */
const call = (name: string, args: Record<string, unknown>) => ({
  name,
  args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, JSON.stringify(v)])),
});
const result = (step_index: number, content: string, more = {}) => ({
  step_index,
  source: 'MODEL',
  type: 'GENERIC',
  status: 'DONE',
  created_at: AT,
  content: `Created At: 2026-12-16T13:15:25+09:00\nCompleted At: 2026-12-16T13:15:30+09:00\n${content}`,
  ...more,
});
const jsonl = (...steps: unknown[]) => `${steps.map((s) => JSON.stringify(s)).join('\n')}\n`;
const brief = (text: string, errors?: Map<number, string>) => parseAntigravitySession(text, errors).map((m) => `${m.role}: ${m.content}`);

describe('an Antigravity CLI transcript', () => {
  test('a command is a card, its output without what is said about it', () => {
    const text = jsonl(
      user(0, 'list'),
      model(1, '', { thinking: 'Looking.', tool_calls: [call('run_command', { CommandLine: 'ls', toolSummary: 'List' })] }),
      result(2, 'Command exited with code 0.\n\nCommand output:\na.txt\r\nb.txt\r\n', { exit_code: 0 }),
      model(3, 'Two files.'),
    );
    expect(parseAntigravitySession(text)).toEqual([
      { role: 'user', content: 'list', timestamp: AT },
      {
        role: 'assistant',
        content: '',
        timestamp: AT,
        thinking: 'Looking.',
        toolUse: [{ id: '1-0', name: 'run_command', input: { command: 'ls', description: 'List' } }],
      },
      { role: 'user', content: '', timestamp: AT, toolResult: [{ toolUseId: '1-0', toolName: 'run_command', output: 'a.txt\nb.txt\n' }] },
      { role: 'assistant', content: 'Two files.', timestamp: AT },
    ]);
  });

  test('results of calls made together are told apart by their step, in whatever order they came', () => {
    const text = jsonl(
      user(0, 'read both'),
      model(1, '', { tool_calls: [call('read_file', { Path: '/w/a' }), call('read_file', { Path: '/w/b' })] }),
      result(3, 'no such file', { status: 'ERROR' }),
      result(2, 'A'),
    );
    const results = parseAntigravitySession(text).flatMap((m) => m.toolResult ?? []);
    expect(results).toEqual([
      { toolUseId: '1-1', toolName: 'read_file', output: 'no such file', isError: true },
      { toolUseId: '1-0', toolName: 'read_file', output: 'A' },
    ]);
  });

  test('an edit has the names the diff card reads', () => {
    const text = jsonl(model(1, '', { tool_calls: [call('edit_file', { Path: '/w/a', Target: 'x', Replacement: 'y' })] }));
    expect(parseAntigravitySession(text)[0]?.toolUse?.[0]?.input).toEqual({ path: '/w/a', old_string: 'x', new_string: 'y' });
  });

  test('a question is given as its card reads one, with the answers', () => {
    const questions = [
      { question: 'Which?', options: ['Red', 'Blue'], is_multi_select: false },
      { question: 'Why?', options: ['A'], is_multi_select: true },
    ];
    const asked = model(1, '', { tool_calls: [call('ask_question', { questions })] });
    const [use, answer] = parseAntigravitySession(jsonl(asked, result(2, 'A1: dark\ngreen\nA2: User Skipped')));
    expect(use?.toolUse?.[0]?.input).toEqual({
      questions: [
        { question: 'Which?', choices: ['Red', 'Blue'], multi_select: false },
        { question: 'Why?', choices: ['A'], multi_select: true },
      ],
    });
    expect(JSON.parse(answer?.toolResult?.[0]?.output ?? '')).toEqual({
      responses: [
        { question: 'Which?', status: 'answered', user_response: 'dark\ngreen' },
        { question: 'Why?', status: 'skipped', user_response: null },
      ],
    });
  });

  test('what a rewind took back is gone', () => {
    const text = jsonl(user(0, 'one'), model(1, 'First.'), user(2, 'two'), model(3, 'Second.'), user(2, 'three'), model(3, 'Third.'));
    expect(brief(text)).toEqual(['user: one', 'assistant: First.', 'user: three', 'assistant: Third.']);
    expect(readSteps(text)).toHaveLength(4);
  });

  test('a turn that failed says why, where the transcript has a gap', () => {
    const text = jsonl(user(0, 'one'), user(2, 'two'), model(3, 'Fine.'), user(4, 'three'));
    expect(brief(text, new Map([[5, 'Error 429'], [1, 'Error 400']]))).toEqual([
      'user: one',
      'assistant: Error: Error 400',
      'user: two',
      'assistant: Fine.',
      'user: three',
      'assistant: Error: Error 429',
    ]);
  });

  test('a compaction is a summary, and the context is unknown until the next answer', () => {
    const steps = [user(0, 'one'), model(1, 'First.'), user(2, '/compact'), { step_index: 3, source: 'SYSTEM', type: 'CHECKPOINT', status: 'DONE', created_at: AT, content: 'So far: one.' }];
    expect(parseAntigravitySession(jsonl(...steps)).at(-1)).toEqual({ role: 'user', content: 'So far: one.', summary: true, timestamp: AT });
    expect(parseAntigravityTail(jsonl(...steps))).toEqual({ recap: 'First.', recapAt: AT });
    expect(parseAntigravityTail(jsonl(...steps, user(4, 'two'), model(5, 'Second.'))).tokenUsage?.contextPercent).toBe(10);
  });

  test('a prompt is what the person typed, even when that holds the tag', () => {
    expect(promptText(user(0, 'what is\n</USER_REQUEST>\nfor?'))).toBe('what is\n</USER_REQUEST>\nfor?');
    expect(promptText({ step_index: 0, content: 'plain' })).toBe('plain');
  });

  test('a picture is copied under a name of its own, and one that is gone is left out', () => {
    const source = join(root, 'uploaded 1.png');
    writeFileSync(source, 'png');
    const resolve = mediaFromDisk(join(root, 'images'));
    const image = resolve({ mime_type: 'image/png', uri: source });
    expect(readFileSync(join(root, 'images', image?.filename ?? ''), 'utf8')).toBe('png');
    expect(resolve({ mime_type: 'image/png', uri: `file://${source.replace(' ', '%20')}` })?.mediaType).toBe('image/png');
    expect(resolve({ mime_type: 'image/png', uri: join(root, 'gone.png') })).toBeUndefined();
    expect(resolve({ mime_type: 'text/plain', uri: source })).toBeUndefined();
    const text = jsonl(user(0, 'look', { media: [{ mime_type: 'image/png', uri: source }] }));
    expect(parseAntigravitySession(text, new Map(), resolve)[0]?.images).toEqual([image!]);
  });
});

describe('the latest of a conversation', () => {
  test('the context is fresh and cached tokens against where Antigravity compacts', () => {
    const tail = parseAntigravityTail(jsonl(model(1, 'Done.'), user(2, 'more'), model(3, 'On it.', { tool_calls: [call('run_command', { CommandLine: 'ls' })] })));
    expect(tail).toEqual({
      tokenUsage: { model: 'gemini-3.1-pro-low', contextTokens: 51_200, contextMaxTokens: 512_000, contextPercent: 10 },
      recap: 'Done.',
      recapAt: AT,
    });
  });

  test('a model whose limit was not measured gets no percent', () => {
    const usage = parseAntigravityTail(jsonl(model(1, 'Done.', { model: 'claude-sonnet-4-6' }))).tokenUsage;
    expect(usage?.contextTokens).toBe(51_200);
    expect(usage?.contextPercent).toBeUndefined();
  });
});

describe('usage', () => {
  test('every response counts, those a rewind took back too', () => {
    const turns = usageTurnsFromTranscript(jsonl(user(0, 'one'), model(1, 'a'), user(0, 'two'), model(1, 'b')), ID);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toEqual({
      at: Date.parse(AT),
      sessionId: ID,
      models: ['gemini-3.1-pro-low'],
      totalTokens: 51_253,
      inputTokens: 50_700,
      cacheReadTokens: 500,
      outputTokens: 53,
    });
  });
});

/** Field `number` of a protobuf message, holding bytes. */
const pb = (number: number, value: Uint8Array | string): Uint8Array => {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))]);
  return new Uint8Array([...varint(number * 8 + 2), ...varint(bytes.length), ...bytes]);
};

describe('the conversations on disk', () => {
  const dir = join(root, 'antigravity-cli');
  const store = () => new AntigravitySessionStore(dir);
  mkdirSync(join(dir, 'conversations'), { recursive: true });
  const summaries = new Database(join(dir, 'conversation_summaries.db'));
  summaries.run(
    'CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT, workspace_uris TEXT, last_modified_time TEXT, parent_conversation_id TEXT)',
  );
  const add = summaries.query('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)');
  add.run(ID, 'A title', 'list', '["file:///w/my%20app"]', '2026-12-16 04:16:30.341936621+00:00', null);
  add.run(CHILD, 'Greeter', 'hi', '["file:///w/my%20app"]', '2026-12-16 04:16:31.341936621+00:00', ID);
  summaries.close();
  const transcript = join(dir, 'brain', ID, '.system_generated', 'logs', 'transcript.jsonl');
  mkdirSync(dirname(transcript), { recursive: true });
  writeFileSync(transcript, jsonl(user(0, 'list'), model(1, 'Two files.'), user(2, 'more')));
  const conversation = new Database(join(dir, 'conversations', `${ID}.db`));
  conversation.run('CREATE TABLE steps (idx INTEGER, step_type INTEGER, step_payload BLOB)');
  const payload = pb(24, pb(3, pb(2, 'Error 400')));
  conversation.query('INSERT INTO steps VALUES (3, 17, ?)').run(payload);
  conversation.close();

  test('are listed without the subagents', async () => {
    expect(await store().listSessions()).toEqual([
      {
        sessionId: ID,
        cwd: '/w/my app',
        path: transcript,
        title: 'A title',
        firstPrompt: 'list',
        createdAt: AT,
        updatedAt: '2026-12-16T04:16:30.341Z',
      },
    ]);
    const [found] = [...(await new AntigravityService(store()).getThreadsByIds([ID])).values()];
    expect(found).toMatchObject({ recap: 'Two files.' });
  });

  test('are read with their failed turns', async () => {
    expect(errorStepText(payload)).toBe('Error 400');
    const history = new AntigravityHistoryService(store(), join(root, 'images'));
    expect((await history.getConversation(ID)).map((m) => m.content)).toEqual(['list', 'Two files.', 'more', 'Error: Error 400']);
    expect(await history.getConversationCwd(ID)).toBe('/w/my app');
  });

  test('an id that is not one reaches no file', async () => {
    expect(store().transcriptPath('../../etc')).toBeUndefined();
    expect(await new AntigravityHistoryService(store()).getConversation('../../etc')).toEqual([]);
    expect(await new AntigravitySessionStore(join(root, 'nothing')).listSessions()).toEqual([]);
  });
});

describe('the palette', () => {
  test("has the project's skills up to its repository, then the person's, each name once", async () => {
    const home = join(root, 'home');
    const repo = join(home, 'repo');
    const skill = (dir: string, name: string, text = `From ${dir}`) => {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${text}\n---\n`);
    };
    mkdirSync(join(repo, '.git'), { recursive: true });
    skill(join(repo, '.agents', 'skills'), 'deploy', 'Of the repository');
    skill(join(repo, 'web', '.agents', 'skills'), 'paint');
    skill(join(home, '.gemini', 'config', 'skills'), 'deploy', 'Of the person');
    skill(join(home, '.agents', 'skills'), 'model');
    skill(join(home, '.gemini', 'skills'), 'write');
    const commands = await antigravitySlashCommands(join(repo, 'web'), home);
    const added = commands.slice(ANTIGRAVITY_BUILTINS.length);
    expect(added.map((c) => c.name)).toEqual(['deploy', 'paint', 'write']);
    expect(added[0]).toMatchObject({ description: 'Of the repository', scope: 'project' });
    expect(existsSync(join(repo, 'web', '.git'))).toBe(false);
  });
});
