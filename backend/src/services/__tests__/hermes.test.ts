import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HermesService, HermesSessionStore, hermesDbPaths, sessionFromRow } from '../hermes';
import { HermesHistoryService, parseHermesMessages } from '../hermes-history';
import { turnEndIn } from '../hermes-turn-watcher';

let home: string;

function makeDb(path: string): Database {
  const db = new Database(path, { create: true });
  db.run(`CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, cwd TEXT, title TEXT, model TEXT,
    started_at REAL, last_activity_at REAL, ended_at REAL, input_tokens INTEGER, output_tokens INTEGER,
    cache_read_tokens INTEGER, estimated_cost_usd REAL, actual_cost_usd REAL, hidden INTEGER DEFAULT 0)`);
  db.run(`CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT,
    tool_call_id TEXT, tool_calls TEXT, tool_name TEXT, timestamp REAL, finish_reason TEXT, reasoning_content TEXT,
    active INTEGER DEFAULT 1, _compressed_summary INTEGER DEFAULT 0, message_uid TEXT)`);
  return db;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hermes-test-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('hermesDbPaths', () => {
  test('finds the default store and each profile store', () => {
    makeDb(join(home, 'state.db')).close();
    mkdirSync(join(home, 'profiles', 'coder'), { recursive: true });
    makeDb(join(home, 'profiles', 'coder', 'state.db')).close();
    mkdirSync(join(home, 'profiles', 'empty'), { recursive: true });
    expect(hermesDbPaths(home)).toEqual([join(home, 'state.db'), join(home, 'profiles', 'coder', 'state.db')]);
  });
});

describe('sessionFromRow', () => {
  test('leaves out sessions that are not a conversation in a directory', () => {
    expect(sessionFromRow({ id: 'a', source: 'local', cwd: '/w', started_at: 1 }, 'db')).toBeDefined();
    expect(sessionFromRow({ id: 'a', source: 'subagent', cwd: '/w' }, 'db')).toBeUndefined();
    expect(sessionFromRow({ id: 'a', source: 'telegram', cwd: null }, 'db')).toBeUndefined();
    expect(sessionFromRow({ id: 'a', source: 'local', cwd: '/w', hidden: 1 }, 'db')).toBeUndefined();
  });

  test('prefers a reported cost over the estimate, and treats 0 as not reported', () => {
    expect(sessionFromRow({ id: 'a', cwd: '/w', estimated_cost_usd: 0.5, actual_cost_usd: 0 }, 'db')?.costUsd).toBe(0.5);
    expect(sessionFromRow({ id: 'a', cwd: '/w', estimated_cost_usd: 0.5, actual_cost_usd: 0.4 }, 'db')?.costUsd).toBe(0.4);
  });
});

describe('store, thread service and history', () => {
  test('read sessions, first prompt, recap and conversation from the database', async () => {
    const db = makeDb(join(home, 'state.db'));
    db.run(`INSERT INTO sessions (id, source, cwd, title, model, started_at, last_activity_at, input_tokens, output_tokens)
      VALUES ('s1', 'local', '/work', 'Hello', 'moonshotai/kimi-k3', 1000, 1010, 100, 5)`);
    const insert = db.prepare('INSERT INTO messages (session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp, finish_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    insert.run('s1', 'user', 'make hello.txt', null, null, null, 1001, null);
    insert.run('s1', 'assistant', '', null, JSON.stringify([{ id: 'c1', function: { name: 'write_file', arguments: '{"path":"hello.txt"}' } }]), null, 1002, 'tool_calls');
    insert.run('s1', 'tool', '{"ok":true}', 'c1', null, 'write_file', 1003, null);
    insert.run('s1', 'assistant', 'done', null, null, null, 1004, 'stop');
    db.close();

    const store = new HermesSessionStore(() => hermesDbPaths(home));
    const [session] = await store.listSessions();
    expect(session).toMatchObject({ sessionId: 's1', cwd: '/work', firstPrompt: 'make hello.txt', title: 'Hello' });

    const thread = (await new HermesService(store).getThreadsByIds(['s1'])).get('s1');
    expect(thread?.recap).toBe('done');
    expect(thread?.tokenUsage).toMatchObject({ totalInputTokens: 100, totalOutputTokens: 5, model: 'moonshotai/kimi-k3' });

    const conversation = await new HermesHistoryService(store).getConversation('s1');
    expect(conversation.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(conversation[1].toolUse).toEqual([{ id: 'c1', name: 'write_file', input: { path: 'hello.txt' } }]);
    expect(conversation[2].toolResult).toEqual([{ toolUseId: 'c1', toolName: 'write_file', output: '{"ok":true}' }]);
    expect(conversation[3].content).toBe('done');
  });
});

describe('sessions begun with /new', () => {
  test('take their directory from the gateway policy, and a chat platform still has none', async () => {
    const db = makeDb(join(home, 'state.db'));
    db.run('CREATE TABLE state_meta (key TEXT PRIMARY KEY, value TEXT)');
    db.run(`INSERT INTO sessions (id, source, cwd, started_at, last_activity_at) VALUES
      ('new', 'cli', NULL, 1000, 1010), ('tg', 'telegram', NULL, 1000, 1010)`);
    const policy = (platform: string, cwd: string) =>
      JSON.stringify({ entry: { platform }, policy: { cwd, client_env_json: '{}' } });
    db.run('INSERT INTO state_meta VALUES (?, ?), (?, ?)', [
      'gateway.local_policy.v1:new', policy('local', '/work'),
      'gateway.local_policy.v1:tg', policy('telegram', '/srv'),
    ]);
    db.close();
    const sessions = await new HermesSessionStore(() => hermesDbPaths(home)).listSessions();
    expect(sessions.map((s) => [s.sessionId, s.cwd])).toEqual([['new', '/work']]);
  });
});

describe('a history row shows words, not image notes', () => {
  test('the first prompt drops the notes a turn carried', async () => {
    const db = makeDb(join(home, 'state.db'));
    db.run(`INSERT INTO sessions (id, source, cwd, started_at, last_activity_at) VALUES ('s1', 'local', '/work', 1000, 1010)`);
    db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)').run(
      's1',
      'user',
      'first words\n\n[Image attached at: /tmp/a.png]\n[screenshot]',
      1001,
    );
    db.close();

    const [session] = await new HermesSessionStore(() => hermesDbPaths(home)).listSessions();
    expect(session.firstPrompt).toBe('first words');
  });
});

describe('parseHermesMessages', () => {
  test('a row Hermes wrote itself is a one-line notice, a mid-turn message loses its wrapper, hidden rows go', () => {
    const conversation = parseHermesMessages([
      { id: 1, role: 'user', content: 'hello' },
      {
        id: 2, role: 'user', display_kind: 'steer',
        content: '[OUT-OF-BAND USER MESSAGE \u2014 a direct message from the user, delivered once]\nalso this\n[/OUT-OF-BAND USER MESSAGE]',
      },
      { id: 3, role: 'assistant', content: 'ok', finish_reason: 'stop' },
      {
        id: 4, role: 'user', display_kind: 'process_complete',
        display_metadata: JSON.stringify({ display_text: 'Background Process Finished: sleep 20' }),
        content: '[IMPORTANT: Background process done.\n__HERMES_PIPE_603e__0__HERMES_PIPE_603e__\n]',
      },
      { id: 5, role: 'user', display_kind: 'internal_notification', content: '[IMPORTANT: Delegation returned.\n__HERMES_CWD_ab12__/x__HERMES_CWD_ab12__\n]\n\n[INTERNAL NOTIFICATION \u2014 generated by the Hermes gateway]' },
      { id: 6, role: 'user', display_kind: 'hidden', content: 'memory nudge' },
      { id: 7, role: 'assistant', content: 'noted', finish_reason: 'stop' },
    ]);
    expect(conversation.map((m) => [m.role, m.content, m.system ?? false])).toEqual([
      ['user', 'hello\n\nalso this', false],
      ['assistant', 'ok', false],
      ['user', 'Background Process Finished: sleep 20', true],
      ['user', 'IMPORTANT: Delegation returned.', true],
      ['assistant', 'noted', false],
    ]);
  });


  test('shows a message kept across compaction once, and drops the injected summary', () => {
    const rows = [
      { id: 1, role: 'user', content: 'first', message_uid: 'u1', active: 0 },
      { id: 2, role: 'assistant', content: 'answer', message_uid: 'u2', active: 0 },
      { id: 3, role: 'user', content: 'Summary of earlier turns', message_uid: 'u3', _compressed_summary: 1 },
      { id: 4, role: 'user', content: 'first', message_uid: 'u1', active: 1 },
      { id: 5, role: 'user', content: 'second', message_uid: 'u5', active: 1 },
    ];
    expect(parseHermesMessages(rows).map((m) => m.content)).toEqual(['first', 'answer', 'second']);
  });

  test('reads text out of a multimodal content list', () => {
    const rows = [{ id: 1, role: 'user', content: JSON.stringify([{ type: 'text', text: 'look' }, { type: 'image_url' }]) }];
    expect(parseHermesMessages(rows)[0].content).toBe('look');
  });
});

describe('getConversation attaches Hermes image notes', () => {
  function insertSession(db: Database) {
    db.run(`INSERT INTO sessions (id, source, cwd, started_at, last_activity_at) VALUES ('s1', 'local', '/work', 1000, 1010)`);
  }

  test('reads the path notes into served images and takes them out of the words', async () => {
    const db = makeDb(join(home, 'state.db'));
    insertSession(db);
    const imagePath = join(home, 'shot.png');
    writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)').run(
      's1',
      'user',
      `look here\n\n[Image attached at: ${imagePath}]\n[screenshot]`,
      1001,
    );
    db.close();

    const imagesDir = join(home, 'images');
    const messages = await new HermesHistoryService(
      new HermesSessionStore(() => hermesDbPaths(home)),
      imagesDir,
    ).getConversation('s1');

    expect(messages.map((m) => m.content)).toEqual(['look here']);
    const [image] = messages[0].images ?? [];
    // Written out by content hash, so the bytes do not ride in the conversation.
    expect(image?.mediaType).toBe('image/png');
    expect(image?.data).toBeUndefined();
    expect(image?.filename).toStartWith('tool-');
    expect(existsSync(join(imagesDir, image?.filename as string))).toBe(true);
  });

  test('a note whose file is gone is left in the words', async () => {
    const db = makeDb(join(home, 'state.db'));
    insertSession(db);
    const content = 'look\n\n[Image attached at: /does/not/exist.png]\n[screenshot]';
    db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)').run(
      's1',
      'user',
      content,
      1001,
    );
    db.close();

    const messages = await new HermesHistoryService(
      new HermesSessionStore(() => hermesDbPaths(home)),
      join(home, 'images'),
    ).getConversation('s1');

    expect(messages[0].content).toBe(content);
    expect(messages[0].images).toBeUndefined();
  });
});

describe('turnEndIn', () => {
  test('reports the turn a stop row ends, with the tools called on the way', () => {
    const calls = JSON.stringify([{ function: { name: 'write_file' } }]);
    const result = turnEndIn([
      { id: 7, role: 'user', content: 'go', tool_calls: null, finish_reason: null },
      { id: 8, role: 'assistant', content: '', tool_calls: calls, finish_reason: 'tool_calls' },
      { id: 9, role: 'tool', content: 'ok', tool_calls: null, finish_reason: null },
      { id: 10, role: 'assistant', content: 'done', tool_calls: null, finish_reason: 'stop' },
    ]);
    expect(result).toEqual({ lastId: 10, internal: false, end: { tools: ['write_file'], text: 'done', internal: false } });
  });

  test('a turn Hermes began itself is marked, and a mid-turn message does not change that', () => {
    const result = turnEndIn([
      { id: 1, role: 'user', content: '[IMPORTANT: Background process ...]', tool_calls: null, finish_reason: null, display_kind: 'process_complete' },
      { id: 2, role: 'user', content: 'and also', tool_calls: null, finish_reason: null, display_kind: 'steer' },
      { id: 3, role: 'assistant', content: 'noted', tool_calls: null, finish_reason: 'stop' },
    ]);
    expect(result.end).toEqual({ tools: [], text: 'noted', internal: true });
    // A turn that carries over from an earlier read keeps what it was begun as.
    expect(turnEndIn([{ id: 4, role: 'assistant', content: 'x', tool_calls: null, finish_reason: 'stop' }], true).end?.internal).toBe(true);
    expect(turnEndIn([{ id: 5, role: 'user', content: 'hi', tool_calls: null, finish_reason: null }], true).internal).toBe(false);
  });

  test('reports nothing while the turn is still calling tools', () => {
    const result = turnEndIn([{ id: 3, role: 'assistant', content: '', tool_calls: '[]', finish_reason: 'tool_calls' }]);
    expect(result).toEqual({ lastId: 3, internal: false, end: undefined });
  });
});
