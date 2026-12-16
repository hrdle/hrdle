import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AnswerRequest, planAnswer, readStructuredQuestion } from '../../pane-question';
import { readAntigravityDialog } from '../antigravity';
import { readPaneQuestion } from '../index';

// Screens of Antigravity CLI 1.5.31, 80 columns wide, `-narrow` ones 42.
const screen = (name: string) => readFileSync(join(import.meta.dir, 'fixtures', `antigravity-${name}.txt`), 'utf8');
const dialog = (name: string) => readAntigravityDialog(screen(name).split('\n'));
const read = async (name: string) => {
  const r = await readStructuredQuestion({ agent: 'antigravity', agentStatus: 'blocked', text: screen(name) });
  if (r.status !== 'question') throw new Error(r.status);
  return r;
};
const plan = async (name: string, answer: Omit<AnswerRequest, 'questionId'>) => {
  const r = await read(name);
  return planAnswer(r, { questionId: r.question.questionId, ...answer });
};

describe("Antigravity CLI's approvals", () => {
  test('a command, with its rows put together across the wraps', async () => {
    const { question } = await read('command-narrow');
    expect(question).toMatchObject({
      kind: 'permission',
      title: 'Command',
      question: 'Run this command?',
      detail: 'sleep 4 && echo hello > /etc/hrdle-lab-nope; ls',
      options: [
        { label: 'Yes, run command' },
        {
          label:
            "Yes, and always allow in this conversation for commands that start with 'sleep 4 && echo hello > /etc/hrdle-lab-nope; ls'",
        },
        {
          label:
            "Yes, and always allow for commands that start with 'sleep 4 && echo hello > /etc/hrdle-lab-nope; ls' (Persist to settings.json)",
        },
        { label: 'No, cancel', freeText: true, textOptional: true },
      ],
    });
  });

  test('an edit keeps its diff and drops the hint under it', async () => {
    const { question } = await read('edit-narrow');
    expect(question.title).toBe('Pending edit');
    expect(question.question).toBe('Accept this file edit?');
    expect(question.detail?.split('\n')).toEqual(['/home/me/work/clients/example/2026/applica', '  1  -  line one', '  1  +  line 1']);
  });

  test('a digit answers, and words go in through Tab on the refusal', async () => {
    expect(await plan('command-narrow', { choices: [1] })).toEqual({ ok: true, steps: [{ kind: 'keys', data: '2' }] });
    expect(await plan('command-narrow', { choices: [3] })).toEqual({ ok: true, steps: [{ kind: 'keys', data: '4' }] });
    expect(await plan('command-narrow', { choices: [3], text: 'use echo' })).toEqual({
      ok: true,
      steps: [
        { kind: 'keys', data: '\x1b[B\x1b[B\x1b[B\t' },
        { kind: 'prompt', data: 'use echo' },
      ],
    });
  });

  test('a refusal to read a file takes no words', async () => {
    const { question } = await read('file-access');
    expect(question).toMatchObject({ title: 'File access', question: 'Allow access to this file?' });
    expect(question.options[1]).toEqual({ index: 1, label: 'No, deny access' });
  });

  test('the plain refusal takes the words, not the ones that refuse from now on', async () => {
    const text = screen('command-narrow').replace('  4. No, cancel', "  4. No, cancel\n  5. No, and always deny for 'sleep'");
    const r = await readStructuredQuestion({ agent: 'antigravity', agentStatus: 'blocked', text });
    if (r.status !== 'question') throw new Error(r.status);
    expect(r.question.options.map((o) => o.textOptional ?? false)).toEqual([false, false, false, true, false]);
  });

  test('nothing is answered over a refusal someone is writing at the terminal', async () => {
    expect(dialog('command-amend')?.typing).toBe(true);
    expect(await readStructuredQuestion({ agent: 'antigravity', agentStatus: 'blocked', text: screen('command-amend') })).toEqual({ status: 'none' });
    expect(readPaneQuestion('antigravity', { lines: screen('command-amend').split('\n') })).toBeUndefined();
  });
});

describe("Antigravity CLI's questions", () => {
  test('a multi-select, wrapped', async () => {
    const { question } = await read('multi-narrow');
    expect(question).toMatchObject({
      question:
        'Which toppings do you want on it, given that the oven is small and we only have about twenty minutes before everyone arrives?',
      multiSelect: true,
      options: [
        { label: 'Cheese, the mozzarella that has been in the fridge since Monday and needs to be used', checked: false },
        { label: 'Olives', checked: false },
        { label: 'Ham', checked: false },
        { label: 'Write-in...', freeText: true },
      ],
    });
    expect(question.kind).toBeUndefined();
  });

  test('ticks are sent with Enter, the words of a write-in with them', async () => {
    expect(await plan('multi-narrow', { choices: [0, 2] })).toEqual({
      ok: true,
      steps: [{ kind: 'keys', data: '1' }, { kind: 'keys', data: '3' }, { kind: 'send' }],
    });
    expect(await plan('multi-narrow', { choices: [1, 3], text: 'pine' })).toEqual({
      ok: true,
      steps: [{ kind: 'keys', data: '2' }, { kind: 'keys', data: '4' }, { kind: 'type', data: 'pine' }, { kind: 'send' }],
    });
  });

  test('a field left open on the pane is closed before anything else', async () => {
    expect(dialog('write-in')).toMatchObject({ cursor: 2, typing: true, rows: [{ label: '(Recommended) Red' }, { label: 'Blue' }, { label: 'Write-in...' }] });
    expect(await plan('write-in', { choices: [1] })).toEqual({
      ok: true,
      steps: [{ kind: 'keys', data: '\x1b' }, { kind: 'settle' }, { kind: 'keys', data: '2' }],
    });
    expect(dialog('multi-typed')).toMatchObject({ typing: true, rows: [{}, { checked: true }, {}, {}, {}] });
  });

  test('a row past the ninth is walked to', async () => {
    expect(await plan('many', { choices: [10] })).toEqual({
      ok: true,
      steps: [{ kind: 'keys', data: `${'\x1b[B'.repeat(10)}\r` }],
    });
    // The glasses list no more than nine rows.
    expect(readPaneQuestion('antigravity', { lines: screen('many').split('\n') })).toBeUndefined();
  });

  test('the second question of a call is another question', async () => {
    const at = (place: string) =>
      readStructuredQuestion({ agent: 'antigravity', agentStatus: 'blocked', text: screen('many').replace('Question 1/1', `Question ${place}`) });
    const [a, b] = [await at('1/2'), await at('2/2')];
    if (a.status !== 'question' || b.status !== 'question') throw new Error('not read');
    expect(a.question.questionId).not.toBe(b.question.questionId);
  });
});

describe('what Antigravity CLI shows otherwise', () => {
  test('whether to trust a folder, answered with a walk', async () => {
    const { question } = await read('trust-narrow');
    expect(question).toMatchObject({
      kind: 'permission',
      question: 'Do you trust the contents of this project?',
      options: [{ label: 'Yes, I trust this folder' }, { label: 'No, exit' }],
    });
    expect(question.detail?.split('\n')).toEqual([
      '/home/me/my-k/clients/example/2026/applications/appx/untrusted2/a-rather-long-directory-name/nested-project',
      'Antigravity CLI requires permission to read, edit, and execute files here.',
    ]);
    expect(await plan('trust-narrow', { choices: [1] })).toEqual({ ok: true, steps: [{ kind: 'keys', data: '\x1b[B\r' }] });
  });

  test('a panel of its own is not a question', async () => {
    expect(dialog('model')).toBeUndefined();
    expect(await readStructuredQuestion({ agent: 'antigravity', agentStatus: 'idle', text: screen('model') })).toEqual({ status: 'not-blocked' });
  });

  test('a dialog the answer scrolled up is history', () => {
    const after = `${screen('command-narrow')}\n${Array.from({ length: 12 }, (_, i) => `output ${i}`).join('\n')}`;
    expect(readAntigravityDialog(after.split('\n'))).toBeUndefined();
  });

  test('the glasses get the same rows and keys', () => {
    expect(readPaneQuestion('antigravity', { lines: screen('multi-narrow').split('\n') })).toMatchObject({
      multiSelect: true,
      choiceKeys: ['1', '2', '3', '4'],
      choiceSend: '\r',
      options: [{}, { label: '[ ] Olives' }, {}, { label: 'Write-in...', freeText: true }],
    });
  });
});
