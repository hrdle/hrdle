import { beforeEach, describe, expect, test } from 'bun:test';
import type { StructuredQuestion } from '../pane-question';
import {
  describeQuestionChange,
  explainMismatch,
  rememberServedQuestion,
  resetServedQuestions,
} from '../question-mismatch';

const permission = (id: string, detail: string, labels = ['Yes', 'No']): StructuredQuestion => ({
  questionId: id,
  agent: 'claude',
  source: 'screen',
  kind: 'permission',
  title: 'Bash command',
  detail,
  question: 'Do you want to proceed?',
  multiSelect: false,
  options: labels.map((label, index) => ({ index, label })),
});

describe('question mismatch', () => {
  beforeEach(() => resetServedQuestions());

  test('names the detail line that changed between two reads', () => {
    const before = permission('a', 'Convert files\n│ cd /repo\n⠋ Checking');
    const now = permission('b', 'Convert files\n│ cd /repo\n⠙ Checking');
    expect(describeQuestionChange(before, now)).toEqual([
      'detail: 3 -> 3 lines',
      '  - ⠋ Checking',
      '  + ⠙ Checking',
    ]);
  });

  test('names changed options and title', () => {
    const before = permission('a', 'x');
    const now = { ...permission('b', 'x', ['Yes', 'Yes, always', 'No']), title: 'Edit file' };
    expect(describeQuestionChange(before, now)).toEqual([
      'title: "Bash command" -> "Edit file"',
      'options: ["Yes","No"] -> ["Yes","Yes, always","No"]',
    ]);
  });

  test('cuts long lines and caps how many are logged', () => {
    const long = 'x'.repeat(500);
    const before = permission('a', Array.from({ length: 30 }, (_, i) => `${long}${i}`).join('\n'));
    const now = permission('b', '');
    const lines = describeQuestionChange(before, now);
    const removed = lines.filter((l) => l.startsWith('  - '));
    expect(removed.length).toBe(10);
    expect(removed.every((l) => l.length < 200)).toBe(true);
  });

  test('compares against the read the caller was served', () => {
    rememberServedQuestion('w1:%1', permission('a', 'one'));
    const lines = explainMismatch('w1:%1', 'a', permission('b', 'two'));
    expect(lines[0]).toContain('questionId a -> b (permission)');
    expect(lines).toContain('  - one');
    expect(lines).toContain('  + two');
  });

  test('says so when the answered read is unknown', () => {
    const lines = explainMismatch('w1:%1', 'zzz', permission('b', 'two'));
    expect(lines[1]).toBe('the answered question was not served by this server recently');
  });

  test('keeps only the recent reads of a pane', () => {
    for (let i = 0; i < 12; i++) rememberServedQuestion('w1:%1', permission(`q${i}`, `d${i}`));
    expect(explainMismatch('w1:%1', 'q0', permission('n', 'x'))[1]).toContain('not served');
    expect(explainMismatch('w1:%1', 'q11', permission('n', 'x'))).toContain('  - d11');
  });
});
