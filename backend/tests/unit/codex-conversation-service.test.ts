import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexConversationService } from '../../src/services/codex-conversation';

let scratch: string;
let rolloutPath: string;

function writeRollout(lines: object[]): void {
  const text = lines.map(l => JSON.stringify(l)).join('\n') + '\n';
  writeFileSync(rolloutPath, text);
}

describe('CodexConversationService', () => {
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'hrdle-codex-conv-'));
    rolloutPath = join(scratch, 'rollout.jsonl');
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  test('parses user/agent messages in order', async () => {
    writeRollout([
      { timestamp: '2026-05-07T09:47:05Z', type: 'session_meta', payload: {} },
      { timestamp: '2026-05-07T09:47:30Z', type: 'event_msg', payload: { type: 'user_message', message: 'Hello' } },
      { timestamp: '2026-05-07T09:47:35Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Hey', phase: 'commentary' } },
      { timestamp: '2026-05-07T09:48:00Z', type: 'event_msg', payload: { type: 'user_message', message: 'What is on the schedule today?' } },
      { timestamp: '2026-05-07T09:48:05Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Two meetings' } },
    ]);

    const svc = new CodexConversationService();
    const messages = await svc.readRollout(rolloutPath);
    expect(messages).toEqual([
      { role: 'user', content: 'Hello', timestamp: '2026-05-07T09:47:30Z' },
      { role: 'assistant', content: 'Hey', timestamp: '2026-05-07T09:47:35Z' },
      { role: 'user', content: 'What is on the schedule today?', timestamp: '2026-05-07T09:48:00Z' },
      { role: 'assistant', content: 'Two meetings', timestamp: '2026-05-07T09:48:05Z' },
    ]);
  });

  test('attaches function_call/output as toolUse/toolResult', async () => {
    writeRollout([
      { timestamp: '2026-05-07T09:47:30Z', type: 'event_msg', payload: { type: 'user_message', message: 'run ls' } },
      { timestamp: '2026-05-07T09:47:31Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Listing them now' } },
      { timestamp: '2026-05-07T09:47:32Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"ls"}', call_id: 'c1' } },
      { timestamp: '2026-05-07T09:47:33Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'a\nb\nc' } },
      { timestamp: '2026-05-07T09:47:34Z', type: 'event_msg', payload: { type: 'agent_message', message: 'I can see a, b, c' } },
    ]);

    const svc = new CodexConversationService();
    const messages = await svc.readRollout(rolloutPath);
    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(messages[0].content).toBe('run ls');
    expect(messages[1].content).toBe('Listing them now');
    expect(messages[1].toolUse?.[0]).toEqual({ id: 'c1', name: 'exec_command', input: { cmd: 'ls' } });
    expect(messages[2].toolResult?.[0]).toEqual({ toolUseId: 'c1', toolName: 'exec_command', output: 'a\nb\nc' });
    expect(messages[3].content).toBe('I can see a, b, c');
  });

  test('joins consecutive agent_messages with a blank line', async () => {
    writeRollout([
      { timestamp: '2026-05-07T09:47:30Z', type: 'event_msg', payload: { type: 'user_message', message: 'go' } },
      { timestamp: '2026-05-07T09:47:31Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Thinking' } },
      { timestamp: '2026-05-07T09:47:32Z', type: 'event_msg', payload: { type: 'agent_message', message: 'On to the next step' } },
    ]);
    const svc = new CodexConversationService();
    const messages = await svc.readRollout(rolloutPath);
    expect(messages).toHaveLength(2);
    expect(messages[1].role).toBe('assistant');
    expect(messages[1].content).toBe('Thinking\n\nOn to the next step');
  });

  test('returns empty array on missing file', async () => {
    const svc = new CodexConversationService();
    expect(await svc.readRollout(join(scratch, 'does-not-exist.jsonl'))).toEqual([]);
  });

  test('tolerates malformed lines', async () => {
    writeFileSync(rolloutPath, [
      '{not json}',
      '',
      JSON.stringify({ timestamp: '2026-05-07T09:47:30Z', type: 'event_msg', payload: { type: 'user_message', message: 'ok' } }),
    ].map((l) => `${l}\n`).join(''));

    const svc = new CodexConversationService();
    const messages = await svc.readRollout(rolloutPath);
    expect(messages).toEqual([
      { role: 'user', content: 'ok', timestamp: '2026-05-07T09:47:30Z' },
    ]);
  });

  describe('item_completed rollouts', () => {
    const ts = (s: number) => `2026-08-15T09:06:${String(s).padStart(2, '0')}.000Z`;
    const item = (s: number, value: object) => ({
      timestamp: ts(s),
      type: 'event_msg',
      payload: { type: 'item_completed', thread_id: 't', turn_id: 'u', item: value },
    });

    test('reads user and agent turns from items, not from the response_item copies', async () => {
      writeRollout([
        { timestamp: ts(0), type: 'session_meta', payload: { id: 't', cwd: '/w' } },
        { timestamp: ts(1), type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<permissions instructions>' }] } },
        { timestamp: ts(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>/w</cwd>\n</environment_context>' }] } },
        { timestamp: ts(2), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Reply with just OK.' }] } },
        item(2, { type: 'UserMessage', id: 'm1', content: [{ type: 'text', text: 'Reply with just OK.', text_elements: [] }] }),
        item(3, { type: 'Reasoning', id: 'rs1', summary_text: [], raw_content: [] }),
        { timestamp: ts(3), type: 'response_item', payload: { type: 'reasoning', summary: [] } },
        item(4, { type: 'AgentMessage', id: 'a1', content: [{ type: 'Text', text: 'OK' }], phase: 'final_answer' }),
        { timestamp: ts(4), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] } },
        { timestamp: ts(5), type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'OK' } },
      ]);

      expect(await new CodexConversationService().readRollout(rolloutPath)).toEqual([
        { role: 'user', content: 'Reply with just OK.', timestamp: ts(2) },
        { role: 'assistant', content: 'OK', timestamp: ts(4) },
      ]);
    });

    test('pairs a CommandExecution item as one call and its result, ignoring custom_tool_call', async () => {
      writeRollout([
        item(1, { type: 'UserMessage', id: 'm1', content: [{ type: 'text', text: 'what is left to do?' }] }),
        item(2, { type: 'AgentMessage', id: 'a1', content: [{ type: 'Text', text: 'Looking at the repo.' }], phase: 'commentary' }),
        { timestamp: ts(3), type: 'response_item', payload: { type: 'custom_tool_call', status: 'completed', call_id: 'call_1', name: 'exec', input: 'const r = await tools.exec_command({cmd:"git status --short"}); text(r.output)' } },
        { timestamp: ts(4), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call_1', output: [{ type: 'input_text', text: 'Script completed\nOutput:\n' }, { type: 'input_text', text: ' M README.md\n' }] } },
        item(4, {
          type: 'CommandExecution',
          id: 'exec-1',
          command: ['/usr/bin/zsh', '-lc', 'git status --short'],
          cwd: 'file:///w',
          status: 'completed',
          stdout: ' M README.md\n',
          stderr: '',
          aggregated_output: ' M README.md\n',
          exit_code: 0,
        }),
        item(5, { type: 'CommandExecution', id: 'exec-2', command: ['/usr/bin/zsh', '-lc', 'command -v taildrop'], cwd: 'file:///w', status: 'failed', stdout: '', stderr: '', aggregated_output: '', exit_code: 1 }),
        item(6, { type: 'AgentMessage', id: 'a2', content: [{ type: 'Text', text: 'Only the README changed.' }], phase: 'final_answer' }),
      ]);

      const messages = await new CodexConversationService().readRollout(rolloutPath);
      expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
      expect(messages[1].content).toBe('Looking at the repo.');
      expect(messages[1].toolUse).toEqual([{ id: 'exec-1', name: 'exec_command', input: { cmd: 'git status --short', workdir: '/w' } }]);
      expect(messages[2].toolResult).toEqual([{ toolUseId: 'exec-1', toolName: 'exec_command', output: ' M README.md\n' }]);
      expect(messages[3].toolUse?.[0].input).toEqual({ cmd: 'command -v taildrop', workdir: '/w' });
      expect(messages[4].toolResult).toEqual([{ toolUseId: 'exec-2', toolName: 'exec_command', output: '', isError: true }]);
      expect(messages[5].content).toBe('Only the README changed.');
    });

    test('maps FileChange and Extension items to tool calls', async () => {
      const changes = { '/w/notes.txt': { type: 'add', content: 'hello\n' } };
      writeRollout([
        item(1, { type: 'UserMessage', id: 'm1', content: [{ type: 'text', text: 'write a note' }] }),
        item(2, { type: 'FileChange', id: 'exec-3', changes, status: 'completed', stdout: 'Success. Updated the following files:\nA /w/notes.txt\n', stderr: '' }),
        item(3, {
          type: 'Extension',
          kind: 'web.search',
          id: 'exec-4',
          query: 'codex scheduled tasks',
          action: { type: 'search', query: 'codex scheduled tasks', queries: null },
          results: [{ type: 'text_result', domain: 'example.com', title: 'Scheduled tasks', url: 'https://example.com/tasks', snippet: 'Set up' }],
        }),
      ]);

      const messages = await new CodexConversationService().readRollout(rolloutPath);
      expect(messages[1].toolUse).toEqual([{ id: 'exec-3', name: 'apply_patch', input: { path: '/w/notes.txt', changes } }]);
      expect(messages[2].toolResult).toEqual([{ toolUseId: 'exec-3', toolName: 'apply_patch', output: 'Success. Updated the following files:\nA /w/notes.txt\n' }]);
      expect(messages[3].toolUse).toEqual([{
        id: 'exec-4',
        name: 'web.search',
        input: { query: 'codex scheduled tasks', action: { type: 'search', query: 'codex scheduled tasks', queries: null } },
      }]);
      expect(messages[4].toolResult).toEqual([{ toolUseId: 'exec-4', toolName: 'web.search', output: 'Scheduled tasks https://example.com/tasks' }]);
    });

    test('still reads a function_call that has no item', async () => {
      writeRollout([
        item(1, { type: 'UserMessage', id: 'm1', content: [{ type: 'text', text: 'pick one' }] }),
        { timestamp: ts(2), type: 'response_item', payload: { type: 'function_call', name: 'request_user_input', arguments: '{"questions":[]}', call_id: 'c9' } },
        { timestamp: ts(3), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c9', output: 'A' } },
      ]);

      const messages = await new CodexConversationService().readRollout(rolloutPath);
      expect(messages[1].toolUse).toEqual([{ id: 'c9', name: 'request_user_input', input: { questions: [] } }]);
      expect(messages[2].toolResult).toEqual([{ toolUseId: 'c9', toolName: 'request_user_input', output: 'A' }]);
    });
  });

  test('returns [] when threadId is unknown (no DB)', async () => {
    const svc = new CodexConversationService(join(scratch, 'no-db.sqlite'));
    expect(await svc.getConversation('whatever')).toEqual([]);
  });
});
