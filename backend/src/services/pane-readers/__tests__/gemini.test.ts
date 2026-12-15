import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { type PaneQuestionRead, pendingCallOf, planAnswer, readStructuredQuestion, revealTicks } from '../../pane-question';
import { readGeminiDialog } from '../gemini';
import { readPaneQuestion } from '../index';

// Gemini CLI 0.73.0, 80 columns wide and 46 (`-narrow`).
const screen = (name: string) => Bun.file(join(import.meta.dir, 'fixtures', `gemini-${name}.txt`)).text();
const DOWN = '\x1b[B';
const UP = '\x1b[A';
// Typed over whatever the text field held, and deleted.
const EMPTY = 'x\x7f';

const real = { ...pendingCallOf };
afterAll(() => Object.assign(pendingCallOf, real));

const ask = async (text: string, questions?: unknown[]) => {
  pendingCallOf.gemini = () => (questions ? { name: 'ask_user', args: { questions } } : undefined);
  const read = await readStructuredQuestion({ agent: 'gemini', agentStatus: 'blocked', text, agentSessionId: 'a-1' });
  if (read.status !== 'question') throw new Error(read.status);
  return read;
};

const TOPPINGS = {
  question: 'Which toppings?',
  type: 'choice',
  multiSelect: true,
  options: [
    { label: 'Cheese', description: 'Mozzarella' },
    { label: 'Olives', description: 'Black ones' },
  ],
};

describe('Gemini CLI asking to run a tool', () => {
  test('a command, with what it would run', async () => {
    const read = await ask(await screen('shell'));
    expect(read.question).toMatchObject({
      kind: 'permission',
      title: 'Shell',
      question: 'Allow execution of [Shell]?',
      detail: 'sleep 4 && echo hello > out.txt',
      options: [
        { label: 'Allow once' },
        { label: 'Allow for this session' },
        { label: 'No, suggest changes', freeText: true, textOptional: true },
      ],
    });
    const id = read.question.questionId;
    expect(planAnswer(read, { questionId: id, choices: [1] })).toEqual({ ok: true, steps: [{ kind: 'keys', data: '2' }] });
  });

  test('an edit on a narrow pane, without the row that opens an editor', async () => {
    const read = await ask(await screen('edit-narrow'));
    expect(read.question).toMatchObject({ title: 'Edit', question: 'Apply this change?' });
    expect(read.question.detail).toBe('note.txt: line one => line 1\n1 - line one\n1 + line 1\n2   line two');
    expect(read.question.options.map((o) => o.label)).toEqual(['Allow once', 'Allow for this session', 'No, suggest changes']);
    expect(read.keys.keys).toEqual(['1', '2', '\x1b']);
  });

  test('a fetch, whose question is below what it would read', async () => {
    const read = await ask(await screen('fetch'));
    expect(read.question).toMatchObject({ question: 'Do you want to proceed?' });
    expect(read.question.detail).toContain('https://example.com/a');
  });

  test('the hint under the question is not part of it, however narrow the pane', () => {
    const rows = ['? Shell  echo hi > a.txt', 'Allow execution of [Shell]?', 'Redirection detected. To auto-accept,', 'press Shift+Tab', '', '● 1. Allow once', '  2. No, suggest changes (esc)'];
    const box = [`╭${'─'.repeat(38)}╮`, ...rows.map((r) => `│ ${r.padEnd(36)} │`), `╰${'─'.repeat(38)}╯`];
    expect(readGeminiDialog(box)).toMatchObject({ title: 'Shell', question: 'Allow execution of [Shell]?' });
  });

  test('two commands asked about the same way are two questions', async () => {
    const text = await screen('shell');
    const other = await ask(text.replaceAll('echo hello', 'echo adieu'));
    expect(other.question.questionId).not.toBe((await ask(text)).question.questionId);
  });

  test('the folder trust dialog, before there is a conversation', async () => {
    const read = await ask(await screen('trust-narrow'));
    expect(read.question).toMatchObject({
      question: 'Do you trust the files in this folder?',
      options: [{ label: 'Trust folder (newdir)' }, { label: 'Trust parent folder (home)' }, { label: "Don't trust" }],
    });
    expect(read.question.detail).toEndWith('could execute code on your behalf or change the behavior of the CLI.');
  });
});

describe("Gemini CLI's ask_user", () => {
  test('a single choice is answered by its number, or in words', async () => {
    const read = await ask(await screen('ask'), [
      { question: 'Which color do you want?', type: 'choice', options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue' }] },
    ]);
    expect(read.question).toMatchObject({
      multiSelect: false,
      options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue' }, { label: 'Enter a custom value', freeText: true }],
    });
    expect(read.question.kind).toBeUndefined();
    const questionId = read.question.questionId;
    expect(planAnswer(read, { questionId, choices: [1] })).toEqual({ ok: true, steps: [{ kind: 'keys', data: '2' }] });
    const typed = planAnswer(read, { questionId, choices: [2], text: 'Green' });
    expect(typed.ok && typed.steps[0]).toEqual({ kind: 'keys', data: EMPTY });
  });

  test('a list the pane cuts short is read from the call', async () => {
    const read = await ask(await screen('multi'), [TOPPINGS]);
    expect(read.question).toMatchObject({
      multiSelect: true,
      options: [{ label: 'Cheese', checked: false }, { label: 'Olives', checked: false }, { label: 'Enter a custom value', freeText: true }],
    });
    // Past `All of the above` and the field to `Done`, the fifth row.
    expect(read.keys.keys).toEqual(['1', '2', EMPTY]);
    expect(read.keys.send).toBe(`${DOWN.repeat(4)}\r`);
  });

  test('a tick on a row out of sight is seen before anything is pressed', async () => {
    const first = await ask(await screen('multi'), [{ ...TOPPINGS, options: [...TOPPINGS.options, { label: 'Ham' }] }]);
    expect(first.question.options[2]?.checked).toBe(false);
    // The pane has four choices here; the fourth is ticked and not drawn.
    const hidden = { ...first.question, options: [...first.question.options.slice(0, 2), { index: 2, label: 'Ham' }, first.question.options[3]!] };
    const reads: PaneQuestionRead[] = [
      { ...first, question: hidden },
      { ...first, question: { ...hidden, options: hidden.options.map((o) => (o.index === 2 ? { ...o, checked: true } : { ...o, checked: undefined })) } },
    ];
    const written: string[] = [];
    const read = await revealTicks(reads.shift()!, {
      write: async (data) => void written.push(data),
      sleep: async () => {},
      reread: async () => reads.shift()!,
    });
    expect(written).toEqual([DOWN]);
    if (read.status !== 'question') throw new Error(read.status);
    const plan = planAnswer(read, { questionId: read.question.questionId, choices: [0, 2] });
    // Ham is ticked already, and the field is emptied since it is not the answer.
    expect(plan).toEqual({ ok: true, steps: [{ kind: 'keys', data: '1' }, { kind: 'keys', data: EMPTY }, { kind: 'send' }] });
  });

  test('the cursor on the row that finishes, with words left in the field', async () => {
    const four = { question: 'Which four?', type: 'choice', multiSelect: true, options: ['Cheese', 'Olives', 'Ham', 'Corn'].map((label) => ({ label })) };
    const read = await ask(await screen('multi-done'), [four]);
    expect(read.question.options.map((o) => o.label)).toEqual(['Cheese', 'Olives', 'Ham', 'Corn', 'Enter a custom value']);
    expect(read.keys.send).toBe('\r');
    expect(read.keys.keys).toEqual(['1', '2', '3', '4', EMPTY]);
  });

  test('without the call, a list cut short is not passed off as the whole', async () => {
    pendingCallOf.gemini = () => undefined;
    expect(await readStructuredQuestion({ agent: 'gemini', agentStatus: 'blocked', text: await screen('multi'), agentSessionId: 'a-1' })).toEqual({ status: 'none' });
    expect(readPaneQuestion('gemini', { lines: (await screen('multi')).split('\n') })).toBeUndefined();
  });

  test('of several questions, the one in front', async () => {
    const long = {
      ...TOPPINGS,
      question: 'Which **toppings** do you want on it, given that the oven is small and we only have about twenty minutes before everyone arrives?',
    };
    const questions = [{ question: 'A name?', type: 'text' }, long];
    expect((await ask(await screen('tabs-narrow'), questions)).question.question).toBe(long.question);
    pendingCallOf.gemini = () => ({ name: 'ask_user', args: { questions: [questions[0], questions[0]] } });
    expect(
      await readStructuredQuestion({ agent: 'gemini', agentStatus: 'blocked', text: await screen('tabs-narrow'), agentSessionId: 'a-1' }),
    ).toEqual({ status: 'ambiguous' });
  });

  test('a question with no choices takes words', async () => {
    const read = await ask(await screen('text'), [{ question: 'What should it be called?', type: 'text' }]);
    expect(read.question).toMatchObject({ question: 'What should it be called?', options: [{ freeText: true }] });
    const plan = planAnswer(read, { questionId: read.question.questionId, choices: [0], text: 'Pizza' });
    expect(plan.ok).toBe(true);
  });
});

describe('what is not a question', () => {
  test('a picker, and the input box', async () => {
    expect(readGeminiDialog((await screen('model')).split('\n'))).toBeUndefined();
    expect(readGeminiDialog((await screen('idle')).split('\n'))).toBeUndefined();
    expect(await readStructuredQuestion({ agent: 'gemini', agentStatus: 'idle', text: await screen('idle') })).toEqual({ status: 'not-blocked' });
  });

  test('a dialog that has been answered', async () => {
    const after = `${await screen('shell')}\n${(await screen('idle')).split('\n').slice(-8).join('\n')}`;
    expect(readGeminiDialog(after.split('\n'))).toBeUndefined();
  });
});

describe('the glasses', () => {
  test('leave the text field before choosing a row', async () => {
    const text = (await screen('ask')).replace('● 1.  Red', '  1.  Red').replace('  3.  Enter a custom', '● 3.  Enter a custom');
    expect(readPaneQuestion('gemini', { lines: text.split('\n') })?.choiceKeys).toEqual([`${UP}1`, `${UP}2`, UP + EMPTY]);
  });

  test('take an approval with the keys that answer it', async () => {
    expect(readPaneQuestion('gemini', { lines: (await screen('shell')).split('\n') })).toMatchObject({
      question: 'Allow execution of [Shell]?',
      choiceKeys: ['1', '2', '\x1b'],
    });
  });
});
