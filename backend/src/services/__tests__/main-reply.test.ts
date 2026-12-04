import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeLastReply, replyPreview } from '../main-reply';

describe('replyPreview', () => {
  test('reads markdown as a sentence', () => {
    expect(replyPreview('## Done\n\n- **[水分記録](/spaces/water/)** を直しました。\n- `bun test` は通っています')).toBe(
      'Done 水分記録 を直しました。 bun test は通っています',
    );
  });

  test('inline backticks around a fence marker are code, not a fence', () => {
    expect(replyPreview('チャットに ```` ```card ```` のブロックを書けば出せます。\n\n```card\n<style>.x{}</style>\n```')).toBe(
      'チャットに ```card のブロックを書けば出せます。',
    );
  });

  test('drops a card and code listings whole', () => {
    expect(replyPreview('8 件待っています。\n\n```card\n<div>x</div>\n```\n\n以上です。')).toBe('8 件待っています。 以上です。');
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

  test('nothing when the transcript is missing', async () => {
    expect(await claudeLastReply(id, dir)).toBeUndefined();
  });
});
