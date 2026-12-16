import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeLastReply, replyPlainText } from '../main-reply';

describe('replyPlainText', () => {
  test('keeps each line, and the numbers of a numbered list', () => {
    expect(replyPlainText('1. 一行目です\n2. **二行目**です\n3. [三行目](/x)です')).toBe('1. 一行目です\n2. 二行目です\n3. 三行目です');
  });

  test('drops the syntax a plain reader cannot render', () => {
    expect(replyPlainText('## 結果\n\n> 引用\n\n* 箇条書き\n+ もう一つ\n\n---\n\n`bun test` は通っています')).toBe(
      '結果\n\n引用\n\n- 箇条書き\n- もう一つ\n\nbun test は通っています',
    );
  });

  test('a table reads as rows', () => {
    expect(replyPlainText('| 名前 | 数 |\n|---|:---:|\n| りんご | 3 |')).toBe('名前  数\nりんご  3');
  });

  test('drops fenced blocks and leaves at most one blank line between paragraphs', () => {
    expect(replyPlainText('前です。\n\n```card\n<div>x</div>\n```\n\n\n\n後です。')).toBe('前です。\n\n後です。');
  });
});

describe('claudeLastReply', () => {
  let dir: string;
  const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'main-reply-'));
    await mkdir(join(dir, '-home-me-main'), { recursive: true });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('the newest assistant text, passing over tool calls and the person', async () => {
    const lines = [
      { type: 'assistant', timestamp: 't1', message: { content: [{ type: 'text', text: 'older' }] } },
      { type: 'assistant', timestamp: 't2', message: { content: [{ type: 'text', text: '**newest**' }] } },
      { type: 'assistant', timestamp: 't3', message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } },
      { type: 'user', timestamp: 't4', message: { content: 'thanks' } },
    ];
    await writeFile(join(dir, '-home-me-main', `${id}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
    expect(await claudeLastReply(id, dir)).toEqual({ text: 'newest', at: 't2' });
  });

  test('formats with the formatter it is given', async () => {
    const lines = [{ type: 'assistant', timestamp: 't1', message: { content: [{ type: 'text', text: '1. a\n2. b' }] } }];
    await writeFile(join(dir, '-home-me-main', `${id}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
    expect(await claudeLastReply(id, dir)).toEqual({ text: 'a b', at: 't1' });
    expect(await claudeLastReply(id, dir, replyPlainText)).toEqual({ text: '1. a\n2. b', at: 't1' });
  });

  test('nothing when the transcript is missing', async () => {
    expect(await claudeLastReply(id, dir)).toBeUndefined();
  });
});
