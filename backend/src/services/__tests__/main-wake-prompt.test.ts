import { describe, expect, test } from 'bun:test';
import { IDENTITY } from '../../../../shared/identity';
import { readWakeNews } from '../main-wake-prompt';
import { createConversationLineParser } from '../session-history';

// A prompt as hrdle last sent it, before it stopped sending them.
const WAKE = [
  `[${IDENTITY.binaryName}] News from other workspaces, sent automatically:`,
  '- [a — 完了済](/?workspace=w1): marked its task done',
  '',
  'Read what you need (`herdr pane read`), then tell me in a line or two what I need to know or decide.',
].join('\n');

describe('reading an old wake back out of the transcript', () => {
  test('the news lines are kept, the instructions are not', () => {
    expect(readWakeNews(WAKE)).toBe('- [a — 完了済](/?workspace=w1): marked its task done');
    expect(readWakeNews('hello')).toBeNull();
  });

  test('a wake typed into the terminal is unwrapped and shown as news', () => {
    const parse = createConversationLineParser();
    const pasted = `<pasted_content id="3ed8">${WAKE}</pasted_content id="3ed8">`;
    const line = JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: pasted } });
    expect(parse(line)).toMatchObject({ role: 'user', system: true, news: true, content: expect.stringContaining('/?workspace=w1') });
  });
});
