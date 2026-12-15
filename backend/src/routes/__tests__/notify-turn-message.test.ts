import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { firstAnswerLine, generateClaudeSmartMessage, turnMessage, turnMessageDeps } from '../notify';
import { latestTaskComplete } from '../../services/codex';

const claudeDir = join(homedir(), '.claude');
const transcript = join(claudeDir, '.hrdle-test-turn-message.jsonl');

const prompt = (text: string) => ({ type: 'user', message: { role: 'user', content: text } });
const toolUse = (name: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: name, name, input: {} }] } });
const toolResult = (id: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const answer = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

describe('firstAnswerLine', () => {
  test('quotes the first prose line, with no label for the kind of work', () => {
    expect(firstAnswerLine('```\nnoise\n```\nAll 12 tests pass.\nMore.')).toBe('All 12 tests pass.');
  });

  test('a long line is cut to fit', () => {
    expect(firstAnswerLine('x'.repeat(100))).toBe(`${'x'.repeat(77)}...`);
  });

  test('an answer with no prose line has nothing to quote', () => {
    expect(firstAnswerLine('ok')).toBeUndefined();
  });
});

describe('generateClaudeSmartMessage', () => {
  test('quotes the answer that ends the turn', () => {
    const entries = [prompt('fix it'), toolUse('Edit'), toolResult('Edit'), answer('Fixed the off-by-one.')];
    expect(generateClaudeSmartMessage(entries)).toBe('Fixed the off-by-one.');
  });

  test("does not reach past the prompt for the previous turn's answer", () => {
    const entries = [prompt('first'), answer('The first answer.'), prompt('second'), toolUse('Bash'), toolResult('Bash')];
    expect(generateClaudeSmartMessage(entries)).toBeUndefined();
  });
});

describe('turnMessage', () => {
  beforeAll(async () => {
    await mkdir(claudeDir, { recursive: true });
    await writeFile(transcript, [prompt('first'), answer('The first answer.'), prompt('second')].map((e) => JSON.stringify(e)).join('\n'));
  });
  afterAll(async () => {
    await rm(transcript, { force: true });
  });

  test("the Stop hook's own answer wins over a transcript that lags behind it", async () => {
    const body = { hook_event_name: 'Stop', transcript_path: transcript, last_assistant_message: 'The second answer.' };
    expect(await turnMessage(body)).toBe('The second answer.');
  });

  test('a lagging transcript without it gives no line rather than a stale one', async () => {
    expect(await turnMessage({ hook_event_name: 'Stop', transcript_path: transcript })).toBeUndefined();
  });

  test('an agent with no transcript is described by the summary it was sent with', async () => {
    expect(await turnMessage({ hook_event_name: 'Stop', turn_summary: 'Hermes finished.' })).toBe('Hermes finished.');
  });
});

describe('a Codex turn', () => {
  const real = { ...turnMessageDeps };
  const NOW = Date.parse('2026-12-13T07:00:00Z');
  const stop = { hook_event_name: 'Stop', agent: 'codex', session_id: 'thread-1' };
  afterAll(() => Object.assign(turnMessageDeps, real));

  const ending = (end: { text?: string; at?: string } | undefined) => {
    turnMessageDeps.now = () => NOW;
    turnMessageDeps.readCodexTurnEnd = () => end;
  };

  test('a Stop is described by the answer that ended the turn', async () => {
    ending({ text: 'Renamed the helper and updated its callers.', at: '2026-12-13T06:59:58Z' });
    expect(await turnMessage(stop)).toBe('Renamed the helper and updated its callers.');
  });

  test("an end from long ago is not this turn's", async () => {
    ending({ text: 'Renamed the helper and updated its callers.', at: '2026-12-13T06:30:00Z' });
    expect(await turnMessage(stop)).toBeUndefined();
  });

  test('a question is not described by the last answer', async () => {
    ending({ text: 'Renamed the helper and updated its callers.', at: '2026-12-13T06:59:58Z' });
    expect(await turnMessage({ ...stop, hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion' })).toBeUndefined();
  });

  test('a turn that ended without words takes no earlier answer', () => {
    const line = (answer: unknown, timestamp: string) =>
      JSON.stringify({ timestamp, type: 'event_msg', payload: { type: 'task_complete', last_agent_message: answer } });
    expect(latestTaskComplete([line('before', 't1'), line(null, 't2')].join('\n'))).toEqual({ at: 't2' });
  });
});

describe('a Gemini turn', () => {
  const real = { ...turnMessageDeps };
  const stop = { hook_event_name: 'Stop', agent: 'gemini', session_id: 'a-1' };
  afterAll(() => Object.assign(turnMessageDeps, real));

  test('a Stop is described by how the turn ended, when it just did', async () => {
    turnMessageDeps.now = () => Date.parse('2026-12-15T12:00:00Z');
    turnMessageDeps.readGeminiTurnEnd = () => ({ text: 'Rebuilt the page.', at: '2026-12-15T11:59:58Z' });
    expect(await turnMessage(stop)).toBe('Rebuilt the page.');
    turnMessageDeps.readGeminiTurnEnd = () => undefined;
    expect(await turnMessage(stop)).toBeUndefined();
  });
});

describe('a Sakana turn', () => {
  const real = { ...turnMessageDeps };
  const stop = { hook_event_name: 'Stop', agent: 'sakana', session_id: '17-ab' };
  afterAll(() => Object.assign(turnMessageDeps, real));

  test('a Stop is described by how the turn ended, when it just did', async () => {
    turnMessageDeps.now = () => Date.parse('2026-12-15T12:00:00Z');
    turnMessageDeps.readSakanaTurnEnd = () => ({ text: 'Rebuilt the page.', at: '2026-12-15T11:59:58Z' });
    expect(await turnMessage(stop)).toBe('Rebuilt the page.');
    turnMessageDeps.readSakanaTurnEnd = () => ({ text: 'Rebuilt the page.', at: '2026-12-15T11:30:00Z' });
    expect(await turnMessage(stop)).toBeUndefined();
  });
});
