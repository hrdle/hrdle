import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexHistoryService } from '../../src/services/codex-history';

let scratch: string;

function writeRollout(name: string, lines: object[]): void {
  const dir = join(scratch, '2026', '12', '06');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
}

describe('CodexHistoryService first prompt', () => {
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'hrdle-codex-history-'));
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  test('reads it from user_message', async () => {
    writeRollout('rollout-2026-05-07T09-47-05-aaaa.jsonl', [
      { type: 'session_meta', payload: { id: 'old', cwd: '/w' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'Hello' } },
    ]);
    const [session] = await new CodexHistoryService(scratch).getRecentSessions();
    expect(session.firstPrompt).toBe('Hello');
  });

  test('reads it from a UserMessage item, not the environment context message', async () => {
    writeRollout('rollout-2026-12-06T12-16-33-bbbb.jsonl', [
      { type: 'session_meta', payload: { id: 'new', cwd: '/w' } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context></environment_context>' }] } },
      { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'm1', content: [{ type: 'text', text: 'Reply with just OK.' }] } } },
    ]);
    const [session] = await new CodexHistoryService(scratch).getRecentSessions();
    expect(session.firstPrompt).toBe('Reply with just OK.');
  });
});
