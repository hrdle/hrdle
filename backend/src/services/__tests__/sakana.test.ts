import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../../shared/identity';
import { parseSakanaTail, parseSakanaTurnEnd, SakanaService, SakanaSessionStore } from '../sakana';
import { attachedImage, promptWithImages, splitAttachedImages } from '../sakana-images';
import { imageFromDisk, parseSakanaSession, SakanaHistoryService } from '../sakana-history';

// Records as Sakana Code 0.2.1 writes them.
const ID = '1797336344239-2cfe1e71';
const TS = 1797336344242;
const call = (id: string, name: string, args: unknown) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const usage = (context: number, window: number) => ({
  type: 'token_usage', ts: TS + 9, context_tokens: context, context_window: window, compact_limit: 850000, last_output_tokens: 30,
  total_input_tokens: 2400, total_output_tokens: 60, total_cached_input_tokens: 2000,
});
const jsonl = (records: unknown[]) => `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;

const SYSTEM = { type: 'message', ts: TS, role: 'system', content: 'You are SakanaCode.' };
const PROMPT = { type: 'message', ts: TS + 1, role: 'user', content: 'run something' };
const MIDDLEWARE = { type: 'middleware', ts: TS + 2, turn_id: 'sub-0', point: 'model.before_call', applied: [] };
const CALL = {
  type: 'message', ts: TS + 3, role: 'assistant', tool_calls: [call('c1', 'bash', { command: 'echo hi', workdir: '/w' })],
  response_items: [{ type: 'reasoning', encrypted_content: 'x', summary: [{ type: 'summary_text', text: 'Say hi first' }] }],
};
const RESULT = { type: 'message', ts: TS + 4, role: 'tool', content: 'exit code 0\nelapsed 0.1s\nhi\n', tool_call_id: 'c1', exit_code: 0 };
const ANSWER = { type: 'message', ts: TS + 5, role: 'assistant', content: 'It printed hi.' };
const TURN = [SYSTEM, PROMPT, MIDDLEWARE, CALL, RESULT, ANSWER];

describe('a Sakana transcript as a conversation', () => {
  test('pairs a command with its output and leaves out what is not conversation', () => {
    const messages = parseSakanaSession(jsonl([...TURN, usage(1200, 1_000_000), { type: 'accepted', ts: TS, client_message_id: 'x' }]));
    expect(messages.map((m) => [m.role, m.content])).toEqual([['user', 'run something'], ['assistant', ''], ['user', ''], ['assistant', 'It printed hi.']]);
    expect(messages[1]?.thinking).toBe('Say hi first');
    expect(messages[1]?.toolUse).toEqual([{ id: 'c1', name: 'bash', input: { command: 'echo hi', workdir: '/w' } }]);
    expect(messages[2]?.toolResult).toEqual([{ toolUseId: 'c1', toolName: 'bash', output: 'hi\n' }]);
  });

  test('a failure is marked, and keeps the exit code it is read by', () => {
    const results = parseSakanaSession(jsonl([
      { ...CALL, tool_calls: [call('c1', 'bash', {}), call('c2', 'read_file', { path: '/x' }), call('c3', 'read_file', { path: '/log' })] },
      { ...RESULT, content: 'exit code 2\nelapsed 0.1s\nno\n', exit_code: 2 },
      { type: 'message', ts: TS, role: 'tool', content: 'error: denied: reading /x is not allowed by the policy', tool_call_id: 'c2' },
      { type: 'message', ts: TS, role: 'tool', content: 'error: first line of a log\nand its second\n', tool_call_id: 'c3' },
    ])).flatMap((m) => m.toolResult ?? []);
    expect(results.map((r) => r.isError ?? false)).toEqual([true, true, false]);
    expect(results[0]?.output).toStartWith('exit code 2');
  });

  test('a patch is titled by the file it names', () => {
    const input = '*** Begin Patch\n*** Update File: /w/src/main.js\n@@\n-a\n+b\n*** End Patch';
    const [message] = parseSakanaSession(jsonl([{ ...CALL, tool_calls: [call('c1', 'apply_patch', { input })] }]));
    expect(message?.toolUse?.[0]?.input).toEqual({ path: '/w/src/main.js', input });
  });

  test('a compaction and a failed turn are shown as what they are', () => {
    const messages = parseSakanaSession(jsonl([
      { type: 'compaction', ts: TS, summary: 'So far: hi.', replacement: [PROMPT], reason: 'manual' },
      { type: 'turn_failed', ts: TS, turn_id: 'sub-0', message: 'api error 400', error_code: 'llm.http.400' },
    ]));
    expect(messages.map((m) => [m.role, m.content, m.summary])).toEqual([['user', 'So far: hi.', true], ['assistant', 'Error: api error 400', undefined]]);
  });

  test('an image the model was shown is on the call that read it, while the file is the same', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'sakana-img-'));
    const images = join(cwd, 'images');
    const bytes = 'not really a png';
    writeFileSync(join(cwd, 'shot.png'), bytes);
    const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    const shown = (sha: string) => jsonl([
      { ...CALL, tool_calls: [call('c1', 'read_image', { path: 'shot.png' })] },
      { type: 'message', ts: TS, role: 'tool', content: 'Image: shot.png', tool_call_id: 'c1' },
      { type: 'message', ts: TS, role: 'user', content: '(image from the previous tool call)', tool_output_attachments: [{ call_id: 'c1', meta: { mime: 'image/png', decodedBytes: bytes.length, sha256: sha } }] },
    ]);
    const filename = `tool-${sha256.slice(0, 40)}.png`;
    const overwritten = parseSakanaSession(shown('0'.repeat(64)), imageFromDisk(cwd, images));
    expect(overwritten).toHaveLength(2);
    expect(overwritten[1]?.toolResult?.[0]?.images).toBeUndefined();
    expect(parseSakanaSession(shown(sha256), imageFromDisk(cwd, images))[1]?.toolResult?.[0]?.images).toEqual([{ mediaType: 'image/png', filename }]);
    expect(existsSync(join(images, filename))).toBe(true);
    // Kept once seen, after the agent has written the next screenshot over it.
    writeFileSync(join(cwd, 'shot.png'), 'another picture.');
    expect(parseSakanaSession(shown(sha256), imageFromDisk(cwd, images))[1]?.toolResult?.[0]?.images).toHaveLength(1);
  });
});

describe('the latest state in a transcript', () => {
  test('the context percent is measured against the window the record names', () => {
    expect(parseSakanaTail(jsonl([usage(200451, 1_000_000)])).tokenUsage).toMatchObject({ contextTokens: 200451, contextPercent: 20, totalTokens: 2460 });
    expect(parseSakanaTail(jsonl([usage(1200, 0)])).tokenUsage?.contextPercent).toBeUndefined();
  });

  test('the title the model is asked to append is not part of the answer', () => {
    const titled = { ...ANSWER, content: 'It printed <!-- hi -->.\n\n<!--pragma[@std/session-title] {"title":"Greeting"}-->' };
    const text = jsonl([SYSTEM, PROMPT, titled]);
    expect(parseSakanaSession(text).at(-1)?.content).toBe('It printed <!-- hi -->.');
    expect(parseSakanaTail(text).recap).toBe('It printed <!-- hi -->.');
    expect(parseSakanaTurnEnd(text)?.text).toBe('It printed <!-- hi -->.');
  });

  test('words beside a tool call are not the recap', () => {
    const tail = parseSakanaTail(jsonl([...TURN, PROMPT, { ...CALL, content: 'Let me look.' }]));
    expect(tail.recap).toBe('It printed hi.');
  });

  test('a turn ends with its answer or its error, and not before', () => {
    expect(parseSakanaTurnEnd(jsonl([...TURN, usage(1, 1)]))?.text).toBe('It printed hi.');
    expect(parseSakanaTurnEnd(jsonl([...TURN, PROMPT, { type: 'turn_failed', ts: TS, message: 'api error 400' }]))?.text).toBe('api error 400');
    expect(parseSakanaTurnEnd(jsonl([...TURN, PROMPT, CALL]))).toBeUndefined();
  });
});

describe('images attached to a prompt', () => {
  test('are copied into the project, and shown as pictures rather than paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'sakana-attach-'));
    const project = join(root, 'my app');
    const served = join(root, 'served');
    mkdirSync(project);
    mkdirSync(served);
    for (const name of ['1-a.png', '2-b.jpg']) writeFileSync(join(served, name), name);
    const prompt = promptWithImages(project, 'what is this?\nand that?', [join(served, '1-a.png'), join(served, '2-b.jpg')]);
    expect(prompt.split('\n')[0]).toBe(join(project, '.sakana', `${IDENTITY.tmpPrefix}-images`, '1-a.png'));
    expect(splitAttachedImages(prompt)).toEqual({ names: ['1-a.png', '2-b.jpg'], text: 'what is this?\nand that?' });

    const empty = join(root, 'cleared');
    const message = parseSakanaSession(jsonl([{ ...PROMPT, content: prompt }]), undefined, (name) => attachedImage(project, name, empty))[0];
    expect(message?.content).toBe('what is this?\nand that?');
    expect(message?.images).toEqual([{ mediaType: 'image/png', filename: '1-a.png' }, { mediaType: 'image/jpeg', filename: '2-b.jpg' }]);
    expect(existsSync(join(empty, '1-a.png'))).toBe(true);
  });

  test('one that cannot be copied is still named, and a path someone typed is left alone', () => {
    expect(promptWithImages('/nonexistent-project', 'look', ['/tmp/gone.png'])).toBe('/tmp/gone.png\nlook');
    expect(splitAttachedImages('/tmp/a.png look')).toEqual({ names: [], text: '/tmp/a.png look' });
  });
});

describe('the session store', () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), 'sakana-'));
    const project = join(root, 'app');
    mkdirSync(join(project, '.sakana', 'sessions'), { recursive: true });
    const path = join(project, '.sakana', 'sessions', `${ID}.jsonl`);
    writeFileSync(path, jsonl([...TURN, usage(5000, 1_000_000)]));
    const dbPath = join(root, 'sessions.db');
    const db = new Database(dbPath);
    db.run(`CREATE TABLE sessions (id TEXT PRIMARY KEY, project TEXT NOT NULL, ui_kind TEXT, title TEXT NOT NULL DEFAULT '', name TEXT,
      model TEXT NOT NULL DEFAULT '', reasoning_effort TEXT NOT NULL DEFAULT '', turns INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, name_is_manual INTEGER NOT NULL DEFAULT 0)`);
    db.run('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [ID, project, 'cli', 'run something', 'Greeting', 'fugu-max', 'high', 1, TS, TS + 9, 0]);
    db.close();
    return { store: new SakanaSessionStore(dbPath), project, path };
  }

  test('lists a session with its title, model, context and answer', async () => {
    const { store, project } = setup();
    const thread = (await new SakanaService(store).getThreadsByIds([ID, 'missing'])).get(ID);
    expect(thread).toMatchObject({ title: 'Greeting', firstPrompt: 'run something', cwd: project, recap: 'It printed hi.', tokenUsage: { model: 'fugu-max', contextPercent: 0.5 } });
  });

  test('a long turn does not lose the usage it began with', () => {
    const { store, project, path } = setup();
    const session = { sessionId: ID, cwd: project, path, updatedAt: '' };
    store.readTail(session);
    const big = { ...CALL, response_items: [{ type: 'reasoning', encrypted_content: 'x'.repeat(300 * 1024), summary: [] }] };
    appendFileSync(path, jsonl([PROMPT, big]));
    expect(store.readTail(session)).toMatchObject({ recap: 'It printed hi.', tokenUsage: { contextTokens: 5000 } });
  });

  test('history opens the conversation and knows its directory', async () => {
    const { store, project } = setup();
    const history = new SakanaHistoryService(store);
    expect((await history.searchSessions('Greeting'))[0]).toMatchObject({ sessionId: ID, agent: 'sakana', projectPath: project, summary: 'Greeting' });
    expect(await history.getConversation(ID)).toHaveLength(4);
    expect(await history.getConversationCwd(ID)).toBe(project);
    expect(store.readTurnEnd(ID)?.text).toBe('It printed hi.');
  });

  test('no database reads as no sessions', async () => {
    expect(await new SakanaSessionStore('/nonexistent/sessions.db').listSessions()).toEqual([]);
  });
});
