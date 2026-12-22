import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeUsageOf } from '../session-metrics';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'session-metrics-'));
  file = join(dir, 'a.jsonl');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const answer = (input: number, output: number, model = 'claude-a') =>
  `${JSON.stringify({ type: 'assistant', message: { model, usage: { input_tokens: input, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: output } } })}\n`;
const prompt = (text: string) => `${JSON.stringify({ type: 'user', message: { content: text } })}\n`;

describe('claudeUsageOf', () => {
  test('adds up every answer, and takes the context and model from the last', async () => {
    writeFileSync(file, prompt('hi') + answer(10, 1) + prompt('says "usage" itself') + answer(20, 2, 'claude-b') + answer(0, 0, '<synthetic>').replace(/"cache_[a-z_]+":\d,/g, ''));
    expect(await claudeUsageOf(file)).toEqual({
      totalInputTokens: 30,
      totalCacheCreationTokens: 4,
      totalCacheReadTokens: 6,
      totalOutputTokens: 3,
      contextTokens: 0,
      latestModel: 'claude-b',
    });
  });

  test('counts what was added once, and a half-written line only when it is whole', async () => {
    writeFileSync(file, answer(10, 1));
    await claudeUsageOf(file);
    const line = answer(5, 7);
    appendFileSync(file, line.slice(0, 40));
    expect((await claudeUsageOf(file))?.totalOutputTokens).toBe(1);
    appendFileSync(file, line.slice(40));
    expect((await claudeUsageOf(file))?.totalOutputTokens).toBe(8);
    expect((await claudeUsageOf(file))?.totalOutputTokens).toBe(8);
  });

  test('a file cut short or replaced is read from its start', async () => {
    writeFileSync(file, answer(10, 1) + answer(10, 1));
    await claudeUsageOf(file);
    truncateSync(file, answer(10, 1).length);
    expect((await claudeUsageOf(file))?.totalOutputTokens).toBe(1);

    const other = join(dir, 'b.jsonl');
    writeFileSync(other, answer(1, 40) + answer(1, 40) + answer(1, 40));
    renameSync(other, file);
    expect((await claudeUsageOf(file))?.totalOutputTokens).toBe(120);

    // The same file written over with something longer.
    writeFileSync(file, prompt('x'.repeat(5000)) + answer(1, 9));
    expect((await claudeUsageOf(file))?.totalOutputTokens).toBe(9);
  });

  test('a file written over in place is read from its start, wherever the old end now falls', async () => {
    writeFileSync(file, answer(100, 1) + answer(100, 1));
    await claudeUsageOf(file);
    writeFileSync(file, answer(500, 1) + answer(500, 1) + answer(500, 1));
    expect((await claudeUsageOf(file))?.totalInputTokens).toBe(1500);
  });

  test('one written over while its long read waits its turn is read as it is then', async () => {
    const other = join(dir, 'other.jsonl');
    writeFileSync(file, answer(100, 1));
    await claudeUsageOf(file);
    writeFileSync(other, prompt('x'.repeat(30_000_000)));
    appendFileSync(file, prompt('x'.repeat(2_000_000)) + answer(100, 1));
    await Promise.all([claudeUsageOf(other), claudeUsageOf(file)]);
    writeFileSync(file, prompt('y'.repeat(2_500_000)) + answer(9, 1) + answer(9, 1));
    let total: number | undefined;
    for (let i = 0; i < 200 && total !== 18; i++) {
      await Bun.sleep(10);
      total = (await claudeUsageOf(file))?.totalInputTokens;
    }
    expect(total).toBe(18);
  });

  test('a long one is not waited for, and says nothing until it is read', async () => {
    writeFileSync(file, answer(10, 1) + prompt('x'.repeat(2_000_000)) + answer(10, 1));
    expect(await claudeUsageOf(file)).toBeUndefined();
    let usage: Awaited<ReturnType<typeof claudeUsageOf>>;
    for (let i = 0; i < 100 && !usage; i++) {
      await Bun.sleep(10);
      usage = await claudeUsageOf(file);
    }
    expect(usage?.totalOutputTokens).toBe(2);
    // Read on in the background, the totals so far stand.
    appendFileSync(file, prompt('x'.repeat(2_000_000)) + answer(10, 1));
    expect((await claudeUsageOf(file))?.totalOutputTokens).toBe(2);
    for (let i = 0; i < 100 && usage?.totalOutputTokens !== 3; i++) {
      await Bun.sleep(10);
      usage = await claudeUsageOf(file);
    }
    expect(usage?.totalOutputTokens).toBe(3);
  });

  test('two at once count a line once', async () => {
    writeFileSync(file, answer(10, 1));
    await Promise.all([claudeUsageOf(file), claudeUsageOf(file)]);
    appendFileSync(file, answer(10, 1));
    await Promise.all([claudeUsageOf(file), claudeUsageOf(file)]);
    expect((await claudeUsageOf(file))?.totalOutputTokens).toBe(2);
  });

  test('a missing file has no usage', async () => {
    expect(await claudeUsageOf(join(dir, 'none.jsonl'))).toBeUndefined();
  });
});
