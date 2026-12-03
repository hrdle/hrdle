// A live transcript is read from where the last read stopped, not from the top.

import { afterAll, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ConversationMessage } from '../../../../shared/types';
import { readCompleteLines } from '../../utils/jsonl-tail';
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
