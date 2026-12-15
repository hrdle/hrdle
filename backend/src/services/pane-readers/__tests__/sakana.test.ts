import { describe, expect, test } from 'bun:test';
import { planAnswer, readStructuredQuestion } from '../../pane-question';
import { readPaneQuestion } from '../index';
import { readSakanaTrust } from '../sakana';

// Sakana Code 0.2.1 started in a directory with an AGENTS.md, 80 columns wide.
const WRAPPED = [
  '➜  app sakana',
  "Sakana Code may behave in ways you do not intend because of this directory's set",
  'tings (such as AGENTS.md).',
  'Trust the contents of /home/me/projects/a-directory-whose-name-runs-past-the-edg',
  'e/app? [y/N]',
  '',
];

describe('Sakana Code trust prompt', () => {
  test('the directory and the reason, rejoined across the wrap', () => {
    expect(readSakanaTrust(WRAPPED)).toEqual({
      question: 'Trust the contents of /home/me/projects/a-directory-whose-name-runs-past-the-edge/app?',
      detail: "Sakana Code may behave in ways you do not intend because of this directory's settings (such as AGENTS.md).",
    });
  });

  test('once answered it is history', () => {
    expect(readSakanaTrust([...WRAPPED.slice(0, 4), 'e/app? [y/N] y', '', '  Sakana Code'])).toBeUndefined();
    expect(readSakanaTrust(['Overwrite the file? [y/N]'])).toBeUndefined();
  });

  test('is answered with a line of input', async () => {
    const read = await readStructuredQuestion({ agent: 'sakana', agentStatus: 'blocked', text: WRAPPED.join('\n') });
    if (read.status !== 'question') throw new Error(read.status);
    expect(read.question).toMatchObject({ agent: 'sakana', kind: 'permission', options: [{ label: 'Yes' }, { label: 'No' }] });
    expect(planAnswer(read, { questionId: read.question.questionId, choices: [0] })).toEqual({ ok: true, steps: [{ kind: 'keys', data: 'y\r' }] });
    expect(readPaneQuestion('sakana', { lines: WRAPPED })?.choiceKeys).toEqual(['y\r', 'n\r']);
  });

  test('any other Sakana screen asks nothing', async () => {
    expect(await readStructuredQuestion({ agent: 'sakana', agentStatus: 'working', text: '  Working…  (2s · esc interrupt)' })).toEqual({ status: 'not-blocked' });
  });
});
