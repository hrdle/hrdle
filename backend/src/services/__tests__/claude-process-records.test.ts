import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeCodeService, waitingToolOf } from '../claude-code';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'claude-records-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const write = (pid: number, record: unknown) => writeFile(join(dir, `${pid}.json`), JSON.stringify(record));
const records = () => new ClaudeCodeService(dir).getProcessRecords(dir);

describe('getProcessRecords', () => {
  test('tells a conversation nothing was sent in from one that was begun', async () => {
    await write(1, { sessionId: 'fresh', updatedAt: 1 });
    await write(2, { sessionId: 'begun', updatedAt: 1, promptedAt: 5, waitingFor: 'input needed', bridgeSessionId: 'session_x' });
    const read = await records();
    expect(read.get('fresh')).toEqual({ prompted: false, waitingFor: undefined, bridgeSessionId: undefined });
    expect(read.get('begun')).toEqual({ prompted: true, waitingFor: 'input needed', bridgeSessionId: 'session_x' });
  });

  test('a prompt just sent has no transcript to miss yet', async () => {
    await write(1, { sessionId: 'a', promptedAt: 100_000 });
    const service = new ClaudeCodeService(dir);
    expect((await service.getProcessRecords(dir, 101_200)).get('a')?.prompted).toBe(false);
    expect((await service.getProcessRecords(dir, 110_000)).get('a')?.prompted).toBe(true);
  });

  test('the latest of two processes speaks for a conversation', async () => {
    await write(1, { sessionId: 'a', updatedAt: 9, promptedAt: 5 });
    await write(2, { sessionId: 'a', updatedAt: 2, waitingFor: 'permission prompt' });
    expect((await records()).get('a')).toMatchObject({ prompted: true, waitingFor: undefined });
  });

  test('a file that does not parse, or is missing, costs nothing else', async () => {
    await writeFile(join(dir, '1.json'), '{');
    await write(2, { sessionId: 'a' });
    expect([...(await records()).keys()]).toEqual(['a']);
    expect((await new ClaudeCodeService(dir).getProcessRecords(join(dir, 'none'))).size).toBe(0);
  });
});

describe('waitingToolOf', () => {
  test('a question not in the transcript yet is a question', () => {
    expect(waitingToolOf('PendingTool', 'input needed')).toBe('AskUserQuestion');
    expect(waitingToolOf(undefined, 'input needed')).toBe('AskUserQuestion');
  });

  test('an approval and a plan keep the tool they are about', () => {
    expect(waitingToolOf('Bash', 'permission prompt')).toBe('Bash');
    expect(waitingToolOf('ExitPlanMode', 'input needed')).toBe('ExitPlanMode');
    expect(waitingToolOf('PendingTool', undefined)).toBe('PendingTool');
  });
});
