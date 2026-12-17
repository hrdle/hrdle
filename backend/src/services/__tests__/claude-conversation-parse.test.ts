import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConversationMessage } from '../../../../shared/types';
import { composeGreeting } from '../main-greeting';
import { createConversationLineParser, SessionHistoryService } from '../session-history';

/**
 * What the Claude `.jsonl` parser does today, pinned before it is changed.
 *
 * A broken transcript parser does not throw - it renders a conversation that is
 * subtly wrong, which nobody sees until they read one. This file exists so the
 * work that threads message ids through has something to fail against; every
 * assertion here describes behaviour that predates it.
 */

let dir: string;
const service = new SessionHistoryService();

/** The parser reads a file, so it is exercised through one. Private only to
 *  TypeScript, and the point is to test it exactly as it is. */
function parse(path: string): Promise<ConversationMessage[]> {
  return (service as unknown as { parseJsonlFile(p: string): Promise<ConversationMessage[]> }).parseJsonlFile(path);
}

async function write(lines: unknown[]): Promise<string> {
  const path = join(dir, 'conversation.jsonl');
  await writeFile(path, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
  return path;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'claude-parse-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('what reaches the transcript', () => {
  it('keeps a plain exchange, with its timestamp', async () => {
    const messages = await parse(
      await write([
        { type: 'user', uuid: 'u1', timestamp: '2026-08-16T00:00:00Z', message: { content: 'hello' } },
        { type: 'assistant', uuid: 'a1', timestamp: '2026-08-16T00:00:01Z', message: { content: [{ type: 'text', text: 'hi' }] } },
      ]),
    );

    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ role: 'user', content: 'hello', timestamp: '2026-08-16T00:00:00Z' });
    expect(messages[1]).toMatchObject({ role: 'assistant', content: 'hi' });
    // The anchor a summary points back at.
    expect(messages.map((m) => m.id)).toEqual(['u1', 'a1']);
  });

  it('joins text blocks and collects thinking separately', async () => {
    const messages = await parse(
      await write([
        {
          type: 'assistant',
          uuid: 'a1',
          message: {
            content: [
              { type: 'thinking', thinking: 'first thought' },
              { type: 'text', text: 'line one' },
              { type: 'text', text: 'line two' },
              { type: 'thinking', thinking: 'second thought' },
            ],
          },
        },
      ]),
    );

    expect(messages[0].content).toBe('line one\nline two');
    expect(messages[0].thinking).toBe('first thought\n\nsecond thought');
  });

  it('ignores anything that is not a user or assistant message', async () => {
    const messages = await parse(
      await write([
        { type: 'summary', summary: 'a recap' },
        { type: 'system', content: 'noise' },
        { type: 'user' },
        { type: 'user', uuid: 'u1', message: { content: 'kept' } },
      ]),
    );

    expect(messages.map((m) => m.content)).toEqual(['kept']);
  });

  it('skips a line that is not JSON rather than losing the file', async () => {
    const messages = await parse(
      await write([
        { type: 'user', uuid: 'u1', message: { content: 'before' } },
        'this line is not json {',
        { type: 'user', uuid: 'u2', message: { content: 'after' } },
      ]),
    );

    expect(messages.map((m) => m.content)).toEqual(['before', 'after']);
  });

  it('drops a message with nothing in it', async () => {
    const messages = await parse(
      await write([
        { type: 'user', uuid: 'u1', message: { content: '' } },
        { type: 'assistant', uuid: 'a1', message: { content: [] } },
        { type: 'user', uuid: 'u2', message: { content: 'kept' } },
      ]),
    );

    expect(messages).toHaveLength(1);
  });
});

describe('tool calls and their results', () => {
  it('carries a call, and pairs the result with the call name', async () => {
    const messages = await parse(
      await write([
        {
          type: 'assistant',
          uuid: 'a1',
          message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: '/a.ts' } }] },
        },
        {
          type: 'user',
          uuid: 'u1',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'file body' }] },
        },
      ]),
    );

    expect(messages[0].toolUse).toEqual([{ id: 'tu_1', name: 'Read', input: { file_path: '/a.ts' } }]);
    // The name comes from the call, which is a message earlier - the pairing
    // ConversationViewer relies on to draw one card instead of two.
    expect(messages[1].toolResult?.[0]).toMatchObject({ toolUseId: 'tu_1', toolName: 'Read', output: 'file body' });
  });

  it('takes the text out of a block-shaped result and keeps images aside', async () => {
    const messages = await parse(
      await write([
        {
          type: 'user',
          uuid: 'u1',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu_2',
                content: [
                  { type: 'text', text: 'line a' },
                  { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
                  { type: 'text', text: 'line b' },
                ],
              },
            ],
          },
        },
      ]),
    );

    expect(messages[0].toolResult?.[0].output).toBe('line a\nline b');
    expect(messages[0].toolResult?.[0].images).toEqual([{ mediaType: 'image/png', data: 'AAAA' }]);
  });

  it('marks an error result as one', async () => {
    const messages = await parse(
      await write([
        {
          type: 'user',
          uuid: 'u1',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tu_3', content: 'boom', is_error: true }] },
        },
      ]),
    );

    expect(messages[0].toolResult?.[0].isError).toBe(true);
  });
});

describe('what the transcript hides', () => {
  it('drops the harness own messages', async () => {
    const messages = await parse(
      await write([
        { type: 'user', uuid: 'u1', message: { content: '<system-reminder>internal</system-reminder>' } },
        { type: 'user', uuid: 'u2', message: { content: '<local-command-caveat>internal</local-command-caveat>' } },
        { type: 'user', uuid: 'u3', message: { content: 'a person speaking' } },
      ]),
    );

    expect(messages.map((m) => m.content)).toEqual(['a person speaking']);
  });

  it('reads a slash command back as it was typed', async () => {
    const messages = await parse(
      await write([
        { type: 'user', uuid: 'u1', message: { content: '<command-name>/release</command-name><command-args>v1</command-args>' } },
      ]),
    );

    expect(messages[0].content).toBe('/release v1');
  });

  it('reads a local command written as a system record', async () => {
    const messages = await parse(
      await write([
        { type: 'system', subtype: 'local_command', uuid: 'u1', content: '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>' },
        { type: 'system', subtype: 'local_command', uuid: 'u2', content: '<local-command-stdout>Kept model as `Haiku`</local-command-stdout>' },
        { type: 'system', subtype: 'turn_duration', uuid: 'u3', content: 'ignored' },
      ]),
    );

    expect(messages.map((m) => [m.role, m.content])).toEqual([
      ['user', '/model'],
      ['user', 'Kept model as `Haiku`'],
    ]);
  });

  it('reads a message sent while a turn was running as the person speaking', async () => {
    const queued = (uuid: string, attachment: Record<string, unknown>) => ({
      type: 'attachment',
      uuid,
      timestamp: '2026-12-04T06:39:53.477Z',
      attachment: { type: 'queued_command', ...attachment },
      rendered: [{ content: '<system-reminder>\nThe user sent a new message while you were working:\n...' }],
      renderedRole: 'system',
    });
    const messages = await parse(
      await write([
        queued('q1', { prompt: '進捗ってどこかでわかりますか？', commandMode: 'prompt', origin: { kind: 'human' }, humanTurn: true }),
        queued('q2', {
          prompt: [
            { type: 'text', text: '[Image #1] ここも' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
          ],
          commandMode: 'prompt',
          origin: { kind: 'human' },
        }),
        queued('q3', { prompt: 'no origin recorded', commandMode: 'prompt' }),
        queued('q4', {
          prompt: '<task-notification><status>completed</status></task-notification>',
          commandMode: 'task-notification',
          origin: { kind: 'task-notification', producer: 'session-task' },
        }),
        { type: 'attachment', uuid: 'q5', attachment: { type: 'skill_listing', content: 'x' } },
      ]),
    );

    expect(messages.map((m) => [m.id, m.role, m.content, !!m.system])).toEqual([
      ['q1', 'user', '進捗ってどこかでわかりますか？', false],
      ['q2', 'user', '[Image #1] ここも', false],
      ['q3', 'user', 'no origin recorded', false],
    ]);
    expect(messages[1].images).toEqual([{ mediaType: 'image/png', data: 'AAAA' }]);
  });

  it('carries the images the person attached', async () => {
    const image = (data: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } });
    const messages = await parse(
      await write([
        { type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text: ' [Image #9] [Image #10]' }, image('A'), image('B')] } },
        { type: 'user', uuid: 'u2', message: { role: 'user', content: [{ type: 'text', text: '[Image #3] これって何？' }, image('C')] } },
        { type: 'user', uuid: 'u3', message: { role: 'user', content: [{ type: 'text', text: 'typed [Image #1] by hand' }] } },
      ]),
    );

    expect(messages.map((m) => [m.id, m.content, m.images?.map((i) => i.data)])).toEqual([
      ['u1', ' [Image #9] [Image #10]', ['A', 'B']],
      ['u2', '[Image #3] これって何？', ['C']],
      ['u3', 'typed [Image #1] by hand', undefined],
    ]);
  });

  it('drops what Claude Code adds to a turn, such as an expanded skill', async () => {
    const messages = await parse(
      await write([
        { type: 'user', uuid: 'u1', message: { content: '<command-message>hello</command-message>\n<command-name>/hello</command-name>' } },
        { type: 'user', uuid: 'u2', isMeta: true, message: { content: [{ type: 'text', text: 'Base directory for this skill: /x' }] } },
      ]),
    );

    expect(messages.map((m) => m.content)).toEqual(['/hello']);
  });

  it('marks the summary a compaction leaves, whatever it starts with', async () => {
    const messages = await parse(
      await write([
        { type: 'user', uuid: 'u1', isCompactSummary: true, message: { content: '<tag/>\nThis session is being continued...' } },
        { type: 'user', uuid: 'u2', message: { content: 'next' } },
      ]),
    );

    expect(messages.map((m) => m.summary)).toEqual([true, undefined]);
  });

  it('strips terminal escape sequences', async () => {
    // Written as \x1b rather than pasted: a raw ESC in a source file is
    // invisible in review and survives a copy only by luck.
    const coloured = '\x1b[31mred\x1b[0m plain';
    const messages = await parse(await write([{ type: 'user', uuid: 'u1', message: { content: coloured } }]));

    expect(messages[0].content).toBe('red plain');
  });

  it('truncates a very long message, and says so', async () => {
    const long = 'x'.repeat(6000);
    const messages = await parse(await write([{ type: 'user', uuid: 'u1', message: { content: long } }]));

    expect(messages[0].content).toContain('...(truncated)...');
    expect(messages[0].content.length).toBeLessThan(long.length);
  });
});

describe('what a slash command printed', () => {
  it('keeps its lines and colors, and drops the tags even with a < inside', async () => {
    const stdout = ' \x1b[1mContext usage\x1b[22m\n\x1b[38;2;255;193;7m⛁ ⛁\x1b[39m  Custom agents: 241 (<0.1%)\n';
    const path = await write([
      {
        type: 'system',
        subtype: 'local_command',
        uuid: 's1',
        timestamp: '2026-12-04T00:00:00Z',
        content: `<local-command-stdout>${stdout}</local-command-stdout>`,
      },
    ]);
    const [message] = await parse(path);
    expect(message.role).toBe('user');
    expect(message.content).toBe(' Context usage\n⛁ ⛁  Custom agents: 241 (<0.1%)');
    expect(message.commandOutput).toBe(stdout.trimEnd());
  });

  it('is not a card when it printed nothing', async () => {
    const path = await write([
      {
        type: 'user',
        uuid: 'u1',
        timestamp: '2026-12-04T00:00:00Z',
        message: { role: 'user', content: '<local-command-stdout>\x1b[2m\x1b[22m</local-command-stdout>' },
      },
    ]);
    const messages = await parse(path);
    expect(messages.every((m) => m.commandOutput === undefined)).toBe(true);
  });
});

describe('a prompt pasted through the terminal', () => {
  it('loses only the wrapper Claude Code marks a paste with', () => {
    const parse = createConversationLineParser();
    const line = JSON.stringify({
      type: 'user',
      uuid: 'u2',
      message: { role: 'user', content: '<pasted_content>line one\nline two</pasted_content>' },
    });
    const message = parse(line);
    expect(message?.content).toBe('line one\nline two');
    expect(message?.system).toBeUndefined();
  });

  it('leaves out the greeting a new main is sent', () => {
    const parse = createConversationLineParser();
    const pasted = `<pasted_content id="1">${composeGreeting('Introduce yourself.')}</pasted_content id="1">`;
    const line = JSON.stringify({ type: 'user', uuid: 'g1', message: { role: 'user', content: pasted } });
    expect(parse(line)).toBeNull();
  });
});

describe('thinking the terminal shows as text', () => {
  const line = (thinkingDisplay: string | undefined, thinking: string) =>
    JSON.stringify({
      type: 'assistant',
      uuid: 'a1',
      ...(thinkingDisplay ? { thinkingDisplay } : {}),
      message: { role: 'assistant', content: [{ type: 'thinking', thinking, signature: 'x' }] },
    });

  it('shows an update as what the agent said', () => {
    const message = createConversationLineParser()(line('updates', '中身は変わりません。\n\n'));
    expect(message?.content).toBe('中身は変わりません。');
    expect(message?.thinking).toBeUndefined();
  });

  it('keeps other thinking folded, and drops an empty update', () => {
    expect(createConversationLineParser()(line(undefined, 'weighing it'))?.thinking).toBe('weighing it');
    expect(createConversationLineParser()(line('updates', ''))).toBeNull();
  });
});

describe('files sent to the person', () => {
  const send = (uuid: string, files: string[]) => ({
    type: 'assistant',
    uuid,
    cwd: '/home/u/p',
    message: { content: [{ type: 'tool_use', id: `t-${uuid}`, name: 'SendUserFile', input: { files } }] },
  });

  it('carries the directory a relative path is relative to, and only then', async () => {
    const [relative, absolute] = await parse(await write([send('a1', ['docs/a.pdf']), send('a2', ['/tmp/a.pdf'])]));
    expect(relative.cwd).toBe('/home/u/p');
    expect(absolute.cwd).toBeUndefined();
  });
});
