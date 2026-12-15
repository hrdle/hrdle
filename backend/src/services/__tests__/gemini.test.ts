import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GeminiService, GeminiSessionStore, geminiProjectTempDir, geminiTokenLimit, parseGeminiTail } from '../gemini';
import { GEMINI_BUILTINS, geminiSlashCommands } from '../gemini-commands';
import { GeminiHistoryService, parseGeminiSession } from '../gemini-history';
import { promptWithGeminiImages, splitAttachedImages } from '../gemini-images';
import { pendingCall, replayGemini, turnEndOf } from '../gemini-transcript';
import { usageTurnsFromTranscript } from '../gemini-usage';

const root = mkdtempSync(join(tmpdir(), 'gemini-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ID = '54cadd5f-c826-46d1-a389-b78d93d80f74';
const AT = '2026-12-15T15:00:00.000Z';
const TOKENS = { input: 104_858, output: 42, cached: 500, thoughts: 11, tool: 0, total: 104_911 };

const meta = { sessionId: ID, startTime: AT, lastUpdated: AT, kind: 'main' };
const user = (id: string, text: string, more = {}) => ({ id, timestamp: AT, type: 'user', content: [{ text }], ...more });
const gemini = (id: string, content: string, more = {}) => ({
  id,
  timestamp: AT,
  type: 'gemini',
  content,
  thoughts: [],
  tokens: TOKENS,
  model: 'gemini-3.1-pro-preview',
  ...more,
});
const call = (name: string, args: unknown, status: string, response?: unknown, parts?: unknown[]) => ({
  id: `${name}_0`,
  name,
  args,
  status,
  ...(response ? { result: [{ functionResponse: { id: `${name}_0`, name, response, ...(parts ? { parts } : {}) } }] } : {}),
});
const jsonl = (...records: unknown[]) => `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
const brief = (text: string) => parseGeminiSession(text).map((m) => `${m.role}: ${m.content}`);

describe('a Gemini CLI transcript', () => {
  test('a message written again is one message, and its result the turn after', () => {
    const args = { command: 'ls', description: 'List' };
    const output = '<untrusted_context>\nOutput: a.txt\nb.txt\nProcess Group PGID: 12\n</untrusted_context>';
    const messages = parseGeminiSession(
      jsonl(
        meta,
        user('c', '<session_context>\nThis is the Gemini CLI.'),
        user('u1', 'list'),
        { $set: { lastUpdated: AT } },
        gemini('g1', '', { thoughts: [{ subject: 'Looking', description: 'At the files.' }] }),
        gemini('g1', '', { thoughts: [{ subject: 'Looking', description: 'At the files.' }], toolCalls: [call('run_shell_command', args, 'scheduled')] }),
        gemini('g1', '', {
          thoughts: [{ subject: 'Looking', description: 'At the files.' }],
          toolCalls: [call('run_shell_command', args, 'success', { output })],
        }),
        { id: 'r1', type: 'user', content: [{ functionResponse: { id: 'run_shell_command_0', response: { output } } }] },
        gemini('g2', 'Two files.'),
      ),
    );
    expect(messages).toEqual([
      { role: 'user', content: 'list', timestamp: AT },
      {
        role: 'assistant',
        content: '',
        timestamp: AT,
        thinking: '**Looking**\nAt the files.',
        toolUse: [{ id: 'run_shell_command_0', name: 'run_shell_command', input: args }],
      },
      {
        role: 'user',
        content: '',
        timestamp: AT,
        toolResult: [{ toolUseId: 'run_shell_command_0', toolName: 'run_shell_command', output: 'a.txt\nb.txt' }],
      },
      { role: 'assistant', content: 'Two files.', timestamp: AT },
    ]);
  });

  test('a prompt shows as typed, not with the files it named', () => {
    expect(brief(jsonl(meta, user('u1', 'read @a.txt\n--- Content', { displayContent: [{ text: 'read @a.txt' }] })))).toEqual(['user: read @a.txt']);
    expect(brief(jsonl(meta, user('u1', 'User has manually exited Plan Mode. Switching to Default mode')))).toEqual([]);
  });

  test('a failed request keeps its prompt, with the reason under it', () => {
    const text = jsonl(
      meta,
      user('u1', 'one'),
      gemini('g1', 'First.'),
      user('u2', 'two'),
      { $patch: { updates: [{ id: 'g1', content: [{ text: 'Musing.', thought: true }, { text: 'First.' }] }], removeIds: ['u2'] } },
      { id: 'e1', type: 'error', timestamp: AT, content: '[API Error: {"error":{"code":400,"message":"bad request"}}]' },
      { id: 'i1', type: 'info', content: 'This request failed.' },
    );
    expect(brief(text)).toEqual(['user: one', 'assistant: First.', 'user: two', 'assistant: Error: bad request']);
    expect(turnEndOf(replayGemini(text).messages)).toEqual({ text: 'bad request', at: AT });
  });

  test('a stopped request keeps its prompt; one taken back with /rewind is gone', () => {
    const asked = [meta, user('u1', 'one'), gemini('g1', 'First.'), user('u2', 'two'), { $rewindTo: 'u2' }];
    expect(brief(jsonl(...asked, { id: 'i1', type: 'info', content: 'Request cancelled.' }))).toEqual(['user: one', 'assistant: First.', 'user: two']);
    expect(brief(jsonl(...asked, user('u3', 'three')))).toEqual(['user: one', 'assistant: First.', 'user: three']);
  });

  test('stopped after a tool has run, it keeps what was done', () => {
    const text = jsonl(
      meta,
      user('u1', 'one'),
      gemini('g1', 'First.'),
      user('u2', 'build it'),
      gemini('g2', 'Building.', { toolCalls: [call('run_shell_command', { command: 'make' }, 'success', { output: 'ok' })] }),
      { id: 'r2', type: 'user', content: [{ functionResponse: { id: 'run_shell_command_0' } }] },
      { $rewindTo: 'u2' },
      { id: 'i1', type: 'info', content: 'Request cancelled.' },
    );
    expect(brief(text)).toEqual(['user: one', 'assistant: First.', 'user: build it', 'assistant: Building.', 'user: ']);
  });

  test("an updated result leaves the rest of its call, and is the call's own", () => {
    const a = { ...call('glob', { pattern: 'a' }, 'success', { output: 'old a' }), id: 'a' };
    const b = { ...call('glob', { pattern: 'b' }, 'success', { output: 'old b' }), id: 'b' };
    const c = { ...call('glob', { pattern: 'c' }, 'success', { output: 'c' }), id: 'c' };
    const both = ['a', 'b'].map((id) => ({ functionResponse: { id, name: 'glob', response: { output: `new ${id}` } } }));
    const messages = parseGeminiSession(
      jsonl(meta, gemini('g1', '', { toolCalls: [a, b, c] }), { $patch: { updates: [{ id: 'g1', toolCalls: [{ id: 'a', result: both }, { id: 'b', result: both }] }] } }),
    );
    expect(messages[0]?.toolUse?.map((t) => t.input)).toEqual([{ pattern: 'a' }, { pattern: 'b' }, { pattern: 'c' }]);
    expect(messages[1]?.toolResult?.map((r) => r.output)).toEqual(['new a', 'new b', 'c']);
  });

  test('a compression keeps what was said, then its summary', () => {
    const text = jsonl(
      meta,
      user('u1', 'one'),
      gemini('g1', 'First.'),
      user('s', 'We did one.'),
      { id: 'a', type: 'gemini', content: [{ text: 'Got it. Thanks for the additional context!' }] },
      user('u1b', 'one'),
      { id: 'g1b', type: 'gemini', content: [{ text: 'First.' }] },
      { $patch: { updates: [], removeIds: ['u1', 'g1'], orderIds: ['s', 'a', 'u1b', 'g1b'] } },
    );
    expect(brief(text)).toEqual(['user: one', 'assistant: First.', 'user: We did one.']);
    expect(parseGeminiSession(text).at(-1)?.summary).toBe(true);
    expect(parseGeminiTail(text).tokenUsage).toMatchObject({ contextTokens: undefined, contextMaxTokens: 1_048_576 });
    expect(parseGeminiTail(text + jsonl(user('u2', 'two'), gemini('g2', 'Second.'))).tokenUsage?.contextPercent).toBe(10);
  });

  test("ask_user is the question card's shape", () => {
    const args = {
      questions: [
        { question: 'Color?', type: 'choice', options: [{ label: 'Red' }, { label: 'Blue' }] },
        { question: 'Start?', type: 'yesno' },
      ],
    };
    const messages = parseGeminiSession(
      jsonl(meta, gemini('g1', '', { toolCalls: [call('ask_user', args, 'success', { output: '{"answers":{"0":"Blue"}}' })] })),
    );
    expect(messages[0]?.toolUse?.[0]?.input).toEqual({
      questions: [
        { question: 'Color?', choices: ['Red', 'Blue'], multi_select: false },
        { question: 'Start?', choices: ['Yes', 'No'], multi_select: false },
      ],
    });
    expect(JSON.parse(messages[1]!.toolResult![0]!.output)).toEqual({
      responses: [
        { question: 'Color?', status: 'answered', user_response: 'Blue' },
        { question: 'Start?', status: 'unanswered', user_response: null },
      ],
    });
  });

  test('a call is pending until it is answered', () => {
    const at = (status: string) => replayGemini(jsonl(meta, gemini('g1', '', { toolCalls: [call('ask_user', { questions: [] }, status)] }))).messages;
    expect(pendingCall(at('scheduled'), 'ask_user')).toMatchObject({ name: 'ask_user' });
    expect(pendingCall(at('success'), 'ask_user')).toBeUndefined();
  });

  test('a refused call is an error, and a picture it read is on its result', () => {
    const inlineData = { mimeType: 'image/png', data: 'AAAA' };
    const messages = parseGeminiSession(
      jsonl(
        meta,
        gemini('g1', '', {
          toolCalls: [call('run_shell_command', {}, 'cancelled', { error: 'User cancelled' }), call('read_file', {}, 'success', { output: 'Binary' }, [{ inlineData }])],
        }),
      ),
    );
    expect(messages[1]?.toolResult).toEqual([
      { toolUseId: 'run_shell_command_0', toolName: 'run_shell_command', output: 'User cancelled', isError: true },
      { toolUseId: 'read_file_0', toolName: 'read_file', output: 'Binary', images: [{ mediaType: 'image/png', data: 'AAAA' }] },
    ]);
  });

  test('the recap is the last answer, not words beside a call', () => {
    const tail = parseGeminiTail(
      jsonl(meta, { $set: { summary: 'List files' } }, gemini('g1', 'Done.'), user('u2', 'more'), gemini('g2', 'I will look.', { toolCalls: [call('glob', {}, 'success')] })),
    );
    expect(tail).toMatchObject({ title: 'List files', recap: 'Done.', tokenUsage: { model: 'gemini-3.1-pro-preview' } });
    expect(geminiTokenLimit('gemma-4-31b-it')).toBe(256_000);
  });
});

test('usage counts an answer once, rolled back or not', () => {
  const turns = usageTurnsFromTranscript(jsonl(meta, gemini('g1', ''), gemini('g1', 'x'), gemini('g2', 'y'), { $rewindTo: 'g1' }), ID);
  expect(turns).toHaveLength(2);
  expect(turns[0]).toEqual({
    at: Date.parse(AT),
    sessionId: ID,
    models: ['gemini-3.1-pro-preview'],
    totalTokens: 104_911,
    inputTokens: 104_358,
    cacheReadTokens: 500,
    outputTokens: 53,
    reasoningTokens: 11,
  });
});

describe('the store', () => {
  const home = join(root, 'home');
  const tmp = join(home, '.gemini', 'tmp');
  const chats = join(tmp, 'app', 'chats');
  const write = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  write(join(tmp, 'app', '.project_root'), '/home/me/app');
  write(join(home, '.gemini', 'projects.json'), JSON.stringify({ projects: { '/home/me/app': 'app' } }));
  write(join(chats, 'session-2026-12-15T15-00-54cadd5f.jsonl'), jsonl(meta, user('u1', 'hello'), gemini('g1', 'Hi.')));
  write(join(chats, 'session-2026-12-15T15-01-aaaaaaaa.jsonl'), jsonl({ ...meta, sessionId: 'aaaaaaaa-1' }));
  write(join(chats, ID, 'child.jsonl'), jsonl({ ...meta, sessionId: 'child', kind: 'subagent' }, gemini('s1', 'x')));
  const store = new GeminiSessionStore(tmp);

  test('a session is listed with its directory, and a subagent is part of its parent', async () => {
    const sessions = await store.listSessions();
    expect(sessions.map((s) => s.sessionId).sort()).toEqual([ID, 'aaaaaaaa-1'].sort());
    expect(await store.findSession(ID)).toMatchObject({ cwd: '/home/me/app', firstPrompt: 'hello' });
    expect(store.subagentTranscripts((await store.findSession(ID))!)).toEqual([join(chats, ID, 'child.jsonl')]);
    expect(store.readLatest(ID)).toHaveLength(2);
    expect((await new GeminiService(store).getThreadsByIds([ID])).get(ID)).toMatchObject({ recap: 'Hi.', tokenUsage: { contextPercent: 10 } });
  });

  test('a file that lost its first line is still the conversation of the pane that has it open', async () => {
    const id = 'bbbbbbbb-c826-46d1-a389-b78d93d80f74';
    const own = join(root, 'headless', 'tmp');
    write(join(own, 'app', '.project_root'), '/home/me/app');
    write(join(own, 'app', 'chats', 'session-2026-12-15T15-02-bbbbbbbb.jsonl'), jsonl(user('u1', 'hello'), gemini('g1', 'Hi.')));
    const other = new GeminiSessionStore(own);
    const history = new GeminiHistoryService(other, join(root, 'images'));
    expect(await history.getConversation(id)).toHaveLength(2);
    expect((await new GeminiService(other).getThreadsByIds([id])).get(id)).toMatchObject({ recap: 'Hi.', firstPrompt: 'hello' });
    expect(other.readLatest(id)).toHaveLength(2);
    expect(await history.getRecentSessions(10)).toEqual([]);
  });

  test('a long conversation keeps its title, and a title added later is not a use of it', async () => {
    const own = join(root, 'long', 'tmp');
    const path = join(own, 'app', 'chats', 'session-2026-12-15T15-02-cccccccc.jsonl');
    write(join(own, 'app', '.project_root'), '/home/me/app');
    write(path, jsonl({ ...meta, sessionId: 'cccccccc-1' }, user('u1', 'hello'), { $set: { summary: 'List files' } }, gemini('g1', 'x'.repeat(300_000)), gemini('g2', 'Hi.')));
    const [session] = await new GeminiSessionStore(own).listSessions();
    expect(session).toMatchObject({ title: 'List files', updatedAt: AT });
  });

  test('one never spoken to is not history', async () => {
    const history = new GeminiHistoryService(store, join(root, 'images'));
    expect((await history.getRecentSessions(10)).map((s) => s.sessionId)).toEqual([ID]);
    expect(await history.getConversation(ID)).toHaveLength(2);
    expect(await history.getConversationCwd(ID)).toBe('/home/me/app');
  });

  test('an attached image is copied where Gemini may read it, and comes back as a picture', () => {
    const dir = geminiProjectTempDir('/home/me/app', tmp);
    expect(dir).toBe(join(tmp, 'app'));
    expect(geminiProjectTempDir('/elsewhere', tmp)).toBeUndefined();
    write(join(root, 'paste.png'), 'png');
    const prompt = promptWithGeminiImages(dir, 'what is this', [join(root, 'paste.png')]);
    const { paths, text } = splitAttachedImages(prompt);
    expect(text).toBe('what is this');
    expect(paths).toHaveLength(1);
    expect(existsSync(paths[0]!)).toBe(true);
    const [message] = parseGeminiSession(jsonl(meta, user('u', prompt)), (path) => ({ mediaType: 'image/png', filename: path.split('/').at(-1) }));
    expect(message).toMatchObject({ content: 'what is this', images: [{ filename: 'paste.png' }] });
  });

  test("the palette is the built-ins, then the person's own", async () => {
    const project = join(root, 'project');
    write(join(home, '.gemini', 'commands', 'git', 'fix.toml'), 'description = "Fix it"\nprompt = "fix"');
    write(join(home, '.gemini', 'commands', 'same.toml'), 'description = "mine"\nprompt = "x"');
    write(join(home, '.gemini', 'commands', 'broken.toml'), 'prompt = ');
    write(join(project, '.gemini', 'commands', 'same.toml'), 'description = "the project\'s"\nprompt = "x"');
    write(join(home, '.agents', 'skills', 'tidy', 'SKILL.md'), '---\nname: tidy\ndescription: Tidy up\n---\n');
    const commands = await geminiSlashCommands(project, home);
    expect(commands.slice(0, GEMINI_BUILTINS.length)).toEqual([...GEMINI_BUILTINS]);
    expect(commands.slice(GEMINI_BUILTINS.length)).toEqual([
      { name: 'git:fix', description: 'Fix it', kind: 'command', scope: 'user' },
      { name: 'same', description: "the project's", kind: 'command', scope: 'project' },
      { name: 'tidy', description: 'Tidy up', kind: 'skill', scope: 'user' },
    ]);
  });
});
