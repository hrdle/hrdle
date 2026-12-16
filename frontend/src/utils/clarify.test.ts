import { describe, expect, test } from 'bun:test';
import { isClarifyCall, parseClarifyInput, parseClarifyResult } from './clarify';

describe('the tool name gate', () => {
  test("only Hermes's clarify and Antigravity CLI's ask_question are read as one", () => {
    expect(isClarifyCall('clarify')).toBe(true);
    expect(isClarifyCall('ask_question')).toBe(true);
    // Claude Code's AskUserQuestion carries `questions` too, but with `options`
    // rather than `choices` - read here it would lose every choice.
    expect(isClarifyCall('AskUserQuestion')).toBe(false);
    expect(isClarifyCall('Bash')).toBe(false);
    expect(isClarifyCall(undefined)).toBe(false);
  });
});

describe('reading a clarify call', () => {
  test('a question with choices is read as one', () => {
    expect(
      parseClarifyInput({
        questions: [{ question: 'どう扱いますか？', choices: ['案A', '案B'] }],
      }),
    ).toEqual([{ question: 'どう扱いますか？', choices: ['案A', '案B'], multiSelect: false }]);
  });

  test('a single question is still an array', () => {
    expect(parseClarifyInput({ questions: [{ question: 'one?' }] })).toEqual([
      { question: 'one?', choices: [], multiSelect: false },
    ]);
  });

  test('multi_select and several questions travel', () => {
    expect(
      parseClarifyInput({
        questions: [
          { question: 'pick some', choices: ['a', 'b'], multi_select: true },
          { question: 'and this', choices: ['c'] },
        ],
      }),
    ).toEqual([
      { question: 'pick some', choices: ['a', 'b'], multiSelect: true },
      { question: 'and this', choices: ['c'], multiSelect: false },
    ]);
  });

  test('anything that is not a question is left alone', () => {
    expect(parseClarifyInput({ command: 'ls' })).toBeNull();
    expect(parseClarifyInput({ questions: [] })).toBeNull();
    expect(parseClarifyInput({ questions: [{ choices: ['a'] }] })).toBeNull();
    expect(parseClarifyInput({ questions: ['just a string'] })).toBeNull();
  });
});

describe('reading a clarify result', () => {
  test('an answered question carries the words', () => {
    expect(
      parseClarifyResult(
        JSON.stringify({
          responses: [
            { question: 'どう扱いますか？', choices_offered: ['案A', '案B'], status: 'answered', user_response: '案A' },
          ],
          outcome: 'submitted',
        }),
      ),
    ).toEqual({
      responses: [{ question: 'どう扱いますか？', status: 'answered', answer: '案A' }],
      outcome: 'submitted',
    });
  });

  test('a multi-select answer is joined', () => {
    expect(
      parseClarifyResult(
        JSON.stringify({
          responses: [{ question: 'q', status: 'answered', user_response: ['a', 'b'] }],
          outcome: 'submitted',
        }),
      )?.responses[0].answer,
    ).toBe('a, b');
  });

  test('a timed-out question answers nothing, and says so', () => {
    expect(
      parseClarifyResult(
        JSON.stringify({
          responses: [{ question: 'q', choices_offered: ['a'], status: 'unanswered', user_response: null }],
          outcome: 'timed_out',
        }),
      ),
    ).toEqual({
      responses: [{ question: 'q', status: 'unanswered', answer: null }],
      outcome: 'timed_out',
    });
  });

  test('output that is not a clarify result is left alone', () => {
    expect(parseClarifyResult('ls: no such file')).toBeNull();
    expect(parseClarifyResult('{"answers": {}}')).toBeNull();
  });
});
