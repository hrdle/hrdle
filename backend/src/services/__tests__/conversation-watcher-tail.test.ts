// A live transcript is read from where the last read stopped, not from the top.

import { afterAll, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ConversationMessage } from '../../../../shared/types';
import { readCompleteLines, readLinesBackward } from '../../utils/jsonl-tail';
import { claudeProjectDirName } from '../../utils/claude-project-path';
import { ConversationWatcher } from '../conversation-watcher';

const home = mkdtempSync(join(tmpdir(), 'watcher-tail-'));
const projectsDir = join(home, '.claude', 'projects');

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const user = (uuid: string, content: string) =>
  `${JSON.stringify({ type: 'user', uuid, timestamp: new Date().toISOString(), message: { role: 'user', content } })}\n`;
const toolCall = (uuid: string, id: string, name: string) =>
  `${JSON.stringify({
    type: 'assistant',
    uuid,
    timestamp: new Date().toISOString(),
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input: {} }] },
  })}\n`;
const toolResult = (uuid: string, id: string) =>
  `${JSON.stringify({
    type: 'user',
    uuid,
    timestamp: new Date().toISOString(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  })}\n`;

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await Bun.sleep(20);
}

describe('readCompleteLines', () => {
  test('leaves a line without its newline for the next read', async () => {
    const file = join(home, 'partial.jsonl');
    const line = user('u1', '日本語の行');
    const bytes = Buffer.from(line);
    // Cut inside a multi-byte character.
    const cut = bytes.indexOf(Buffer.from('語')) + 1;
    writeFileSync(file, bytes.subarray(0, cut));

    const seen: string[] = [];
    const first = await readCompleteLines(file, 0, (l) => seen.push(l));
    expect(first).toBe(0);
    expect(seen).toEqual([]);

    appendFileSync(file, bytes.subarray(cut));
    const second = await readCompleteLines(file, first ?? 0, (l) => seen.push(l));
    expect(second).toBe(bytes.length);
    expect(seen).toEqual([line.trimEnd()]);
  });

  test('reports a file shorter than the offset', async () => {
    const file = join(home, 'short.jsonl');
    writeFileSync(file, user('u1', 'a'));
    expect(await readCompleteLines(file, 10_000, () => {})).toBeNull();
  });
});

describe('a watched transcript', () => {
  test('sends only the messages in lines appended since the last read', async () => {
    const workingDir = join(home, 'project');
    mkdirSync(workingDir, { recursive: true });
    const id = 'aaaaaaaa-2222-3333-4444-555555555555';
    const dir = join(projectsDir, claudeProjectDirName(workingDir));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${id}.jsonl`);
    writeFileSync(file, user('u1', 'first') + toolCall('a1', 'tool-1', 'Bash'));

    const watcher = new ConversationWatcher(projectsDir);
    const initial = await watcher.start(workingDir, id);
    expect(initial.map((m) => m.id)).toEqual(['u1', 'a1']);

    const updates: ConversationMessage[][] = [];
    watcher.onUpdate((messages) => updates.push(messages));

    // The result of a call made before the watch began still knows its tool.
    const result = toolResult('r1', 'tool-1');
    appendFileSync(file, result.slice(0, 20));
    await Bun.sleep(200);
    expect(updates).toEqual([]);

    appendFileSync(file, result.slice(20) + user('u2', 'second'));
    await until(() => updates.flat().length >= 2);
    watcher.stop();

    const sent = updates.flat();
    expect(sent.map((m) => m.id)).toEqual(['r1', 'u2']);
    expect(sent[0].toolResult?.[0].toolName).toBe('Bash');
  });
});

describe('readLinesBackward', () => {
  test('hands over complete lines last first, with where each starts, and skips one still being written', async () => {
    const file = join(home, 'backward.jsonl');
    // Longer than a read, so lines are put together across reads.
    const long = 'x'.repeat(300 * 1024);
    const lines = ['first', long, '日本語', 'last'];
    writeFileSync(file, `${lines.join('\n')}\n{"half":`);

    const seen: Array<[string, number]> = [];
    await readLinesBackward(file, Number.MAX_SAFE_INTEGER, (line, start) => {
      seen.push([line, start]);
    });
    expect(seen.map(([line]) => line)).toEqual([...lines].reverse());
    const bytes = Buffer.from(`${lines.join('\n')}\n`);
    for (const [line, start] of seen) {
      expect(bytes.subarray(start, start + Buffer.byteLength(line)).toString()).toBe(line);
    }
  });

  test('stops when asked, and reads only before the given end', async () => {
    const file = join(home, 'backward-stop.jsonl');
    writeFileSync(file, 'a\nb\nc\nd\n');
    const seen: string[] = [];
    await readLinesBackward(file, 6, (line) => {
      seen.push(line);
      return line === 'b';
    });
    expect(seen).toEqual(['c', 'b']);
  });
});

describe('a long transcript', () => {
  /** `turns` turns of a prompt, a call and its result, and an answer. */
  function transcript(turns: number): string {
    let text = '';
    for (let t = 0; t < turns; t++) {
      text += user(`p${t}`, `prompt ${t}`);
      text += `${JSON.stringify({ type: 'progress', uuid: `x${t}`, data: 'y'.repeat(2000) })}\n`;
      text += toolCall(`c${t}`, `tool-${t}`, 'Read');
      text += toolResult(`r${t}`, `tool-${t}`);
      text += `${JSON.stringify({ type: 'assistant', uuid: `a${t}`, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `answer ${t}` }] } })}\n`;
    }
    return text;
  }

  async function watched(name: string, text: string) {
    const workingDir = join(home, name);
    mkdirSync(workingDir, { recursive: true });
    const id = `${name.padEnd(8, '0').slice(0, 8)}-2222-3333-4444-555555555555`;
    const dir = join(projectsDir, claudeProjectDirName(workingDir));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${id}.jsonl`);
    writeFileSync(file, text);
    const watcher = new ConversationWatcher(projectsDir);
    const initial = await watcher.start(workingDir, id);
    return { watcher, initial, file };
  }

  test('sends its end first, starting at a turn, and the pages above add up to the whole', async () => {
    const { watcher, initial } = await watched('long', transcript(200));

    expect(initial.length).toBeGreaterThanOrEqual(150);
    expect(initial.length).toBeLessThan(800);
    expect(initial[0].id).toMatch(/^p\d+$/);
    expect(initial.at(-1)?.id).toBe('a199');

    const pages = [initial];
    let cursor = watcher.getOlderCursor();
    expect(cursor).toBeGreaterThan(0);
    while (cursor !== undefined) {
      const page = await watcher.readOlder(cursor);
      expect(page.messages[0]?.id).toMatch(/^p\d+$/);
      pages.unshift(page.messages);
      cursor = page.olderCursor;
    }
    watcher.stop();

    const all = pages.flat();
    expect(all.map((m) => m.id)).toEqual(
      Array.from({ length: 200 }, (_, t) => [`p${t}`, `c${t}`, `r${t}`, `a${t}`]).flat(),
    );
    // Every result was read with the call it answers.
    expect(all.filter((m) => m.toolResult).every((m) => m.toolResult?.[0].toolName === 'Read')).toBe(true);
  });

  test('a short one is sent whole, with nothing above it', async () => {
    const { watcher, initial } = await watched('short', transcript(3));
    expect(initial).toHaveLength(12);
    expect(watcher.getOlderCursor()).toBeUndefined();
    watcher.stop();
  });

  test('a cursor that is not a line start reads as nothing above', async () => {
    const { watcher } = await watched('badcursor', transcript(200));
    const cursor = watcher.getOlderCursor() ?? 0;
    expect(await watcher.readOlder(cursor - 1)).toEqual({ messages: [] });
    expect(await watcher.readOlder(Number.MAX_SAFE_INTEGER)).toEqual({ messages: [] });
    watcher.stop();
  });

  test('lines appended after the end was sent still arrive as updates', async () => {
    const { watcher, file } = await watched('append', transcript(200));
    const updates: ConversationMessage[][] = [];
    watcher.onUpdate((messages) => updates.push(messages));
    appendFileSync(file, user('late', 'later'));
    await until(() => updates.flat().length >= 1);
    watcher.stop();
    expect(updates.flat().map((m) => m.id)).toEqual(['late']);
  });
});
