import { createHash } from 'node:crypto';
import type { AgentProvider } from '../../../shared/types';
import { choiceKeysOf, fieldRowsOf } from './pane-readers/picker-keys';
import type { AgentStatus } from './backend/types';
import { type PaneQuestion, readPaneQuestion } from './pane-readers';
import { type ClaudePermission, readClaudePermission } from './pane-readers/claude-permission';
import { type ClaudeTrust, readClaudeTrust } from './pane-readers/claude-trust';
import { type CodexApproval, readCodexApproval } from './pane-readers/codex';
import {
  type GeminiDialog,
  geminiChoiceKeys,
  geminiRowLabel,
  isGeminiEditorRow,
  isGeminiReject,
  readGeminiDialog,
} from './pane-readers/gemini';
import { readSakanaTrust, SAKANA_TRUST_ANSWERS, type SakanaTrust } from './pane-readers/sakana';
import { readGeminiPendingCall } from './gemini';

/**
 * The question a pane is waiting on, as data a program can relay and answer.
 *
 * The glasses already had all of this, but cut to the G2's panel (a 120-wide
 * question, 52-wide options, nine at most) and with the knowledge of which key
 * answers which row living in the app. A caller relaying the question to a
 * person needs it whole, and a caller answering it needs that knowledge on this
 * side.
 *
 * **Only screens with a reader of their own.** Claude's picker is read by its
 * frame (`pane-readers/claude.ts`) - the chip above and the `Enter to select`
 * footer below - because Claude Code does not write an open `AskUserQuestion`
 * to its transcript until it is answered. Claude's permission prompt has a frame of its own too
 * (`pane-readers/claude-permission.ts`) and is served as `kind: 'permission'`,
 * and so is its folder trust prompt (`pane-readers/claude-trust.ts`), which
 * asks the same thing of a whole folder. Hermes's clarify panel is read off its CLI screen (`pane-readers/hermes.ts`):
 * it reaches no transcript either, and it is the one agent here that wraps by
 * column, so the reader re-joins a word the box broke. Gemini CLI writes the
 * call that asks to its transcript first and draws three of its choices at a
 * time, so there the screen says which question is in front and the call what
 * it offers. Every other agent's
 * prompts are left out: there the screen is read by its shape, and a guess
 * handed to another program is relayed to a person as fact.
 */

export interface StructuredOption {
  index: number;
  label: string;
  description?: string;
  /** Multi-select only: whether the box is ticked on the pane right now. */
  checked?: boolean;
  /** Choosing it means supplying `text`. */
  freeText?: boolean;
  /** With `freeText`: it may also be chosen without text. */
  textOptional?: boolean;
}

export interface StructuredQuestion {
  /**
   * Changes when anything that decides an answer changes - the question, the
   * options, single or multi - and not when a box is ticked. An answer carries
   * it back, so one composed for a question that has since been replaced is
   * refused rather than typed into the next one.
   */
  questionId: string;
  agent: AgentProvider;
  /** `record`: the agent's own record. `screen`: the agent's picker, read by its frame. */
  source: 'record' | 'screen';
  question: string;
  multiSelect: boolean;
  options: StructuredOption[];
  /** Absent for a question; `permission` for a tool waiting to be allowed. */
  kind?: 'permission';
  /** Permission only: what wants it (`Bash command`, `Edit file`) and what it will do. */
  title?: string;
  detail?: string;
}

/** What answering needs and the caller does not: the keys. */
interface AnswerKeys {
  /** Index-aligned with `options`. */
  keys: string[];
  /** Rows of a multi-select that are a text field typed into where it stands. */
  fieldRows: number[];
  /** Options that carry no checkbox on a multi-select (an action, not a tick). */
  actionRows: number[];
  /** The walk to the pane's Submit button and the Enter that presses it. */
  send?: string;
  /** The keys that open a text field in a row (`Tab to amend`); the text and an Enter follow. */
  amend?: { index: number; keys: string };
  /**
   * Steps down the list a row at a time, when it shows a few rows at once: the
   * ticks on the others are not known until they have been on the screen.
   */
  reveal?: { key: string; rows: number };
  /** The text field keeps what was typed in it, and is emptied when it is not the answer. */
  emptyField?: boolean;
}

export type PaneQuestionRead =
  | { status: 'question'; question: StructuredQuestion; keys: AnswerKeys }
  /** Blocked, but on something that is not a question this side reads. */
  | { status: 'none' }
  | { status: 'not-blocked' }
  /** No structured reader for this agent. */
  | { status: 'unsupported'; agent?: AgentProvider }
  /** A call with several questions and the pane does not show which is in front. */
  | { status: 'ambiguous' };

export interface PaneSnapshot {
  agent?: AgentProvider;
  agentSessionId?: string;
  agentStatus?: AgentStatus;
  /** The pane's text, escape sequences stripped. */
  text: string | null;
}

/** Where an agent's record of the question it has open is read from. */
export const pendingCallOf = { gemini: readGeminiPendingCall };

const BOX = /^\[([ xX*✓✔])\]\s*/;

function questionIdOf(
  agent: AgentProvider,
  question: string,
  multiSelect: boolean,
  labels: string[],
  context?: string,
): string {
  return createHash('sha256')
    .update(JSON.stringify([agent, question, multiSelect, labels, context ?? null]))
    .digest('hex')
    .slice(0, 16);
}

function fromPicker(picker: PaneQuestion, agent: AgentProvider): PaneQuestionRead {
  const fieldRows = fieldRowsOf(picker) ?? [];
  const pickerKeys = choiceKeysOf(picker, fieldRows.length > 0 ? fieldRows : undefined) ?? [];
  const actionRows: number[] = [];
  const options: StructuredOption[] = picker.options.map((o, i) => {
    const box = o.label.match(BOX);
    const option: StructuredOption = { index: i, label: box ? o.label.slice(box[0].length).trim() : o.label };
    if (o.detail) option.description = o.detail;
    if (picker.multiSelect) {
      if (box) option.checked = box[1] !== ' ';
      else actionRows.push(i);
    }
    if (o.freeText) option.freeText = true;
    return option;
  });
  const question = picker.question ?? '';
  return {
    status: 'question',
    question: {
      questionId: questionIdOf(agent, question, picker.multiSelect, options.map((o) => o.label)),
      agent,
      source: 'screen',
      question,
      multiSelect: picker.multiSelect,
      options,
    },
    keys: {
      keys: options.map((_, i) => pickerKeys[i] ?? String(i + 1)),
      fieldRows,
      actionRows,
      ...(picker.choiceSend ? { send: picker.choiceSend } : {}),
    },
  };
}

/** Detail lines past this are a long diff, and the pane shows the rest. */
const MAX_PERMISSION_DETAIL_LINES = 40;

function fromPermission(p: ClaudePermission): PaneQuestionRead {
  // The last "No" row is the one that tells Claude what to do instead.
  const deny = p.amend ? p.options.findLastIndex((o) => /^no\b/i.test(o.label)) : -1;
  const options: StructuredOption[] = p.options.map((o, i) => ({
    index: i,
    label: o.label,
    ...(o.description ? { description: o.description } : {}),
    ...(i === deny ? { freeText: true, textOptional: true } : {}),
  }));
  const detail = p.detail.slice(0, MAX_PERMISSION_DETAIL_LINES).join('\n');
  const steps = deny - p.cursor;
  const walk = (steps > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(steps));
  return {
    status: 'question',
    question: {
      // The detail is in the id: two Bash prompts in a row ask the same
      // question with the same rows, and an answer meant for the first must not
      // allow the second.
      questionId: questionIdOf('claude', p.question, false, options.map((o) => o.label), `${p.title}\n${detail}`),
      agent: 'claude',
      source: 'screen',
      kind: 'permission',
      title: p.title,
      ...(detail ? { detail } : {}),
      question: p.question,
      multiSelect: false,
      options,
    },
    keys: {
      keys: options.map((_, i) => String(i + 1)),
      fieldRows: [],
      actionRows: [],
      ...(deny >= 0 ? { amend: { index: deny, keys: `${walk}\t` } } : {}),
    },
  };
}

function fromTrust(t: ClaudeTrust): PaneQuestionRead {
  const options: StructuredOption[] = t.options.map((label, index) => ({ index, label }));
  const walk = (to: number) => {
    const steps = to - t.cursor;
    return `${(steps > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(steps))}\r`;
  };
  const question = t.body.join('\n') || t.title;
  return {
    status: 'question',
    question: {
      questionId: questionIdOf('claude', question, false, options.map((o) => o.label), `${t.title}\n${t.folder}`),
      agent: 'claude',
      source: 'screen',
      kind: 'permission',
      title: t.title,
      detail: t.folder,
      question,
      multiSelect: false,
      options,
    },
    keys: { keys: options.map((_, i) => walk(i)), fieldRows: [], actionRows: [] },
  };
}

function fromCodexApproval(a: CodexApproval): PaneQuestionRead {
  // The row answered by Esc declines and hands the input box back, so what to
  // do instead is a prompt sent after it.
  const options: StructuredOption[] = a.options.map((o, i) => ({
    index: i,
    label: o.label,
    ...(o.key === '\x1b' ? { freeText: true, textOptional: true } : {}),
  }));
  const detail = a.detail.slice(0, MAX_PERMISSION_DETAIL_LINES).join('\n');
  return {
    status: 'question',
    question: {
      // The detail is in the id, as for Claude's prompt: two commands asked in a
      // row read the same question with the same rows.
      questionId: questionIdOf('codex', a.question, false, options.map((o) => o.label), detail),
      agent: 'codex',
      source: 'screen',
      kind: 'permission',
      ...(detail ? { detail } : {}),
      question: a.question,
      multiSelect: false,
      options,
    },
    keys: { keys: a.options.map((o) => o.key), fieldRows: [], actionRows: [] },
  };
}

function fromSakanaTrust(t: SakanaTrust): PaneQuestionRead {
  const options = SAKANA_TRUST_ANSWERS.map((a, index) => ({ index, label: a.label }));
  return {
    status: 'question',
    question: {
      questionId: questionIdOf('sakana', t.question, false, options.map((o) => o.label)),
      agent: 'sakana',
      source: 'screen',
      kind: 'permission',
      ...(t.detail ? { detail: t.detail } : {}),
      question: t.question,
      multiSelect: false,
      options,
    },
    keys: { keys: SAKANA_TRUST_ANSWERS.map((a) => a.keys), fieldRows: [], actionRows: [] },
  };
}

interface GeminiAsked {
  question: string;
  multiSelect: boolean;
  options: Array<{ label: string; description?: string }>;
  /** What the field says before anything is typed in it. */
  placeholder?: string;
}

/** The questions of a Gemini `ask_user` call, as its arguments name them. */
function geminiAsked(args: Record<string, unknown> | undefined): GeminiAsked[] {
  return (Array.isArray(args?.questions) ? args.questions : []).map((q) => ({
    question: typeof q?.question === 'string' ? q.question : '',
    multiSelect: q?.multiSelect === true,
    options:
      q?.type === 'yesno'
        ? [{ label: 'Yes' }, { label: 'No' }]
        : (Array.isArray(q?.options) ? q.options : []).filter((o: unknown) => typeof (o as { label?: unknown })?.label === 'string'),
    placeholder: typeof q?.placeholder === 'string' ? q.placeholder : undefined,
  }));
}

/** The letters of a question alone: the pane wraps it and draws its Markdown. */
const bareText = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '');

/** Which question of the call is in front, or undefined when the pane does not say. */
function geminiInFront(asked: GeminiAsked[], shown: string): GeminiAsked | undefined {
  if (asked.length === 1) return asked[0];
  const text = bareText(shown);
  const same = text ? asked.filter((q) => bareText(q.question) === text) : [];
  return same.length === 1 ? same[0] : undefined;
}

const DOWN = '\x1b[B';

function fromGemini(dialog: GeminiDialog, asked: GeminiAsked[]): PaneQuestionRead {
  const ask = (
    question: Omit<StructuredQuestion, 'questionId' | 'agent' | 'source'>,
    keys: Partial<AnswerKeys> & Pick<AnswerKeys, 'keys'>,
  ): PaneQuestionRead => ({
    status: 'question',
    question: {
      questionId: questionIdOf(
        'gemini',
        question.question,
        question.multiSelect,
        question.options.map((o) => o.label),
        `${question.title ?? ''}\n${question.detail ?? ''}`,
      ),
      agent: 'gemini',
      source: 'screen',
      ...question,
    },
    keys: { fieldRows: [], actionRows: [], ...keys },
  });
  const detail = dialog.detail.slice(0, MAX_PERMISSION_DETAIL_LINES).join('\n');

  if (dialog.kind === 'permission') {
    const rows = dialog.rows.filter((r) => !isGeminiEditorRow(r));
    return ask(
      {
        kind: 'permission',
        ...(dialog.title ? { title: dialog.title } : {}),
        ...(detail ? { detail } : {}),
        question: dialog.question,
        multiSelect: false,
        // Esc stops the turn and gives the input box back, so what to do
        // instead is a prompt sent after it.
        options: rows.map((r, index) => ({
          index,
          label: geminiRowLabel(r),
          ...(isGeminiReject(r) ? { freeText: true, textOptional: true } : {}),
        })),
      },
      { keys: rows.map((r) => (isGeminiReject(r) ? '\x1b' : String(r.number))) },
    );
  }

  if (dialog.kind === 'review') {
    return ask(
      { question: dialog.question, multiSelect: false, options: [{ index: 0, label: 'Submit answers' }] },
      { keys: ['\r'] },
    );
  }

  const front = geminiInFront(asked, dialog.question);
  if (dialog.kind === 'text') {
    return ask(
      {
        question: front?.question ?? dialog.question,
        multiSelect: false,
        options: [{ index: 0, label: front?.placeholder ?? 'Type your answer', freeText: true }],
      },
      { keys: [''] },
    );
  }

  // A plan to approve lists every choice on the screen; a call's own options
  // are taken from the call, since the pane shows three rows of them at a time.
  if (!front && dialog.clipped) return asked.length > 1 ? { status: 'ambiguous' } : { status: 'none' };
  const field = dialog.rows.at(-1)!;
  const choices = front
    ? front.options
    : dialog.rows.slice(0, -1).map((r) => ({ label: r.label, ...(r.description ? { description: r.description } : {}) }));
  const multiSelect = front ? front.multiSelect : field.checked !== undefined;
  // `All of the above` sits between the choices and the field, and ticking every
  // box says the same.
  const all = multiSelect && choices.length > 1 ? 1 : 0;
  const fieldIndex = choices.length;
  const fieldNumber = fieldIndex + all + 1;
  const cursor = dialog.onDone ? fieldNumber + 1 : (dialog.rows.find((r) => r.cursor)?.number ?? 1);
  const rowKeys = geminiChoiceKeys(dialog, fieldNumber);
  const ticked = new Map(dialog.rows.map((r) => [r.number, r.checked]));
  return ask(
    {
      ...(front ? {} : { kind: 'permission' as const, ...(detail ? { detail } : {}) }),
      question: front?.question ?? dialog.question,
      multiSelect,
      options: [
        ...choices.map((o, index) => ({
          index,
          label: o.label,
          ...(o.description ? { description: o.description } : {}),
          ...(multiSelect && ticked.get(index + 1) !== undefined ? { checked: ticked.get(index + 1) } : {}),
        })),
        { index: fieldIndex, label: front ? (front.placeholder ?? 'Enter a custom value') : field.label, freeText: true },
      ],
    },
    {
      keys: [...rowKeys.slice(0, fieldIndex), rowKeys.at(-1)!],
      ...(multiSelect
        ? {
            fieldRows: [fieldIndex],
            send: `${DOWN.repeat(fieldNumber + 1 - cursor)}\r`,
            reveal: { key: DOWN, rows: fieldNumber + 1 },
            emptyField: true,
          }
        : {}),
    },
  );
}

export async function readStructuredQuestion(pane: PaneSnapshot): Promise<PaneQuestionRead> {
  const blocked = pane.agentStatus === 'blocked';
  if (pane.agent === 'claude') {
    // The frame is the evidence, not herdr's status: right after an answer the
    // status can lag the screen by a poll, and the next tab of the call is
    // already drawn.
    const picker = pane.text ? readPaneQuestion('claude', { lines: pane.text.split('\n') }) : undefined;
    if (picker) return fromPicker(picker, 'claude');
    const permission = pane.text ? readClaudePermission(pane.text.split('\n')) : undefined;
    if (permission) return fromPermission(permission);
    const trust = pane.text ? readClaudeTrust(pane.text.split('\n')) : undefined;
    if (trust) return fromTrust(trust);
    return blocked ? { status: 'none' } : { status: 'not-blocked' };
  }
  if (pane.agent === 'codex') {
    // Codex writes an approval request to its rollout only once it is
    // answered; the prompt on the screen is the one source while it waits.
    const approval = pane.text ? readCodexApproval(pane.text.split('\n')) : undefined;
    if (approval) return fromCodexApproval(approval);
    return blocked ? { status: 'none' } : { status: 'not-blocked' };
  }
  if (pane.agent === 'hermes') {
    // Hermes keeps no record of an open question either: its clarify panel is
    // drawn by its CLI and written down only once answered. Its own frame is
    // the evidence, as Claude's is, so herdr's status is not consulted.
    const picker = pane.text ? readPaneQuestion('hermes', { lines: pane.text.split('\n') }) : undefined;
    if (picker) return fromPicker(picker, 'hermes');
    return blocked ? { status: 'none' } : { status: 'not-blocked' };
  }
  if (pane.agent === 'sakana') {
    const trust = pane.text ? readSakanaTrust(pane.text.split('\n')) : undefined;
    if (trust) return fromSakanaTrust(trust);
    return blocked ? { status: 'none' } : { status: 'not-blocked' };
  }
  if (pane.agent === 'gemini') {
    const dialog = pane.text ? readGeminiDialog(pane.text.split('\n')) : undefined;
    if (!dialog) return blocked ? { status: 'none' } : { status: 'not-blocked' };
    // Gemini writes the call to its transcript before it asks, which is where a
    // list the pane cuts short is whole.
    const asking = dialog.kind !== 'permission' && pane.agentSessionId;
    return fromGemini(dialog, asking ? geminiAsked(pendingCallOf.gemini(asking, 'ask_user')?.args) : []);
  }
  return { status: 'unsupported', ...(pane.agent ? { agent: pane.agent } : {}) };
}

// =============================================================================
// Answering
// =============================================================================

export interface AnswerRequest {
  questionId: string;
  /** Indices into `options`. One for a single-select; the full ticked set for a multi-select. */
  choices: number[];
  /** The words for a chosen `freeText` option. */
  text?: string;
}

/**
 * One thing done to the pane. `keys` is split into single keystrokes when sent;
 * `type` is written as one piece; `prompt` is a bracketed paste and an Enter,
 * which is how a free-text row that opened the input box is finished.
 * `send` is the Submit walk, measured again after everything before it, because
 * walking to a field moves the pane's cursor and the walk measured before that
 * starts from the wrong row.
 */
export type AnswerStep =
  | { kind: 'keys'; data: string }
  | { kind: 'type'; data: string }
  | { kind: 'prompt'; data: string }
  | { kind: 'send' };

export type AnswerPlan = { ok: true; steps: AnswerStep[] } | { ok: false; status: 400 | 409; error: string };

export function planAnswer(read: PaneQuestionRead, req: AnswerRequest): AnswerPlan {
  if (read.status !== 'question') {
    return { ok: false, status: 409, error: `no question to answer (${read.status})` };
  }
  const { question, keys } = read;
  if (req.questionId !== question.questionId) {
    return { ok: false, status: 409, error: 'the question on the pane has changed' };
  }
  const n = question.options.length;
  const choices = req.choices;
  if (
    choices.length === 0 ||
    new Set(choices).size !== choices.length ||
    choices.some((c) => !Number.isInteger(c) || c < 0 || c >= n)
  ) {
    return { ok: false, status: 400, error: `choices must be distinct indices in 0..${n - 1}` };
  }
  const text = req.text?.trim() ? req.text : undefined;
  const chosenFree = choices.filter((c) => question.options[c].freeText);
  if (text && chosenFree.length === 0) {
    return { ok: false, status: 400, error: 'text is only accepted with a freeText option' };
  }
  if (!text && chosenFree.some((c) => !question.options[c].textOptional)) {
    return { ok: false, status: 400, error: 'a freeText option needs text' };
  }
  if (chosenFree.length > 1) {
    return { ok: false, status: 400, error: 'only one freeText option can be chosen' };
  }

  const single = (index: number): AnswerPlan => {
    if (text && keys.amend?.index === index) {
      return { ok: true, steps: [{ kind: 'keys', data: keys.amend.keys }, { kind: 'prompt', data: text }] };
    }
    const steps: AnswerStep[] = [{ kind: 'keys', data: keys.keys[index] }];
    if (question.options[index].freeText && text) steps.push({ kind: 'prompt', data: text });
    return { ok: true, steps };
  };

  if (!question.multiSelect) {
    if (choices.length !== 1) return { ok: false, status: 400, error: 'a single-select takes exactly one choice' };
    return single(choices[0]);
  }

  // An option without a box on a multi-select (`Chat about this`) leaves the
  // list rather than ticking a row of it.
  const actions = choices.filter((c) => keys.actionRows.includes(c));
  if (actions.length > 0) {
    if (choices.length !== 1) {
      return { ok: false, status: 400, error: 'an option without a checkbox must be chosen on its own' };
    }
    return single(actions[0]);
  }

  if (question.source !== 'screen' || !keys.send) {
    return { ok: false, status: 409, error: 'this multi-select cannot be submitted from here' };
  }

  const steps: AnswerStep[] = [];
  // Digits first: they tick a box without moving the pane's cursor, so every
  // walk measured on the read still starts where it says.
  for (const option of question.options) {
    if (keys.fieldRows.includes(option.index)) continue;
    const want = choices.includes(option.index);
    if (want !== (option.checked === true)) steps.push({ kind: 'keys', data: keys.keys[option.index] });
  }
  const field = choices.find((c) => keys.fieldRows.includes(c));
  if (field !== undefined && text) {
    // Typed where it stands, without an Enter: Enter on a picker row toggles it.
    if (keys.keys[field]) steps.push({ kind: 'keys', data: keys.keys[field] });
    steps.push({ kind: 'type', data: text });
  } else if (keys.emptyField) {
    for (const row of keys.fieldRows) steps.push({ kind: 'keys', data: keys.keys[row] });
  }
  steps.push({ kind: 'send' });
  return { ok: true, steps };
}

/** One keystroke per write: Claude Code reads a chunk as one key and drops the rest. */
export function splitKeystrokes(data: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < data.length) {
    if (data[i] !== '\x1b') {
      out.push(data[i]);
      i++;
      continue;
    }
    let j = i + 1;
    if (data[j] === '[' || data[j] === 'O') {
      j++;
      while (j < data.length && !/[@-~]/.test(data[j])) j++;
      j++;
    } else {
      j++;
    }
    out.push(data.slice(i, j));
    i = j;
  }
  return out;
}

export interface AnswerIo {
  write: (data: string) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  /** A fresh read of the same pane. */
  reread: () => Promise<PaneQuestionRead>;
}

export const KEYSTROKE_GAP_MS = 40;
/** Long enough for the pane to redraw what the last key did before it is read again. */
export const SETTLE_MS = 400;

/**
 * The question with every tick known, so that a digit is pressed only where it
 * changes one. Moves the pane's cursor down its list, and changes nothing else.
 */
export async function revealTicks(read: PaneQuestionRead, io: AnswerIo): Promise<PaneQuestionRead> {
  if (read.status !== 'question' || !read.keys.reveal) return read;
  const { key, rows } = read.keys.reveal;
  const { questionId } = read.question;
  const ticks = new Map<number, boolean>();
  let now: PaneQuestionRead = read;
  for (let step = 0; step <= rows; step++) {
    if (now.status !== 'question' || now.question.questionId !== questionId) return now;
    const { question, keys } = now;
    for (const o of question.options) if (o.checked !== undefined) ticks.set(o.index, o.checked);
    if (question.options.every((o) => ticks.has(o.index) || keys.fieldRows.includes(o.index))) {
      return { ...now, question: { ...question, options: question.options.map((o) => ({ ...o, checked: ticks.get(o.index) })) } };
    }
    await io.write(key);
    await io.sleep(SETTLE_MS);
    now = await io.reread();
  }
  return { status: 'ambiguous' };
}

export async function executeAnswer(
  steps: AnswerStep[],
  io: AnswerIo,
): Promise<{ ok: true } | { ok: false; error: string }> {
  for (const step of steps) {
    if (step.kind === 'keys') {
      for (const key of splitKeystrokes(step.data)) {
        // Awaited, not merely spaced: two writes in flight arrive in whichever
        // order they finish, and a walk delivered out of order presses
        // whatever it lands on.
        await io.write(key);
        await io.sleep(KEYSTROKE_GAP_MS);
      }
    } else if (step.kind === 'type') {
      await io.write(step.data);
      await io.sleep(KEYSTROKE_GAP_MS);
    } else if (step.kind === 'prompt') {
      await io.sleep(SETTLE_MS);
      await io.write(`\x1b[200~${step.data}\x1b[201~`);
      // Its own write, later: a \r in the same chunk as the paste terminator is
      // taken as part of the paste.
      await io.sleep(80);
      await io.write('\r');
    } else {
      await io.sleep(SETTLE_MS);
      const now = await io.reread();
      const send = now.status === 'question' ? now.keys.send : undefined;
      if (!send) return { ok: false, error: 'the Submit button could not be found after filling in the answer' };
      for (const key of splitKeystrokes(send)) {
        await io.write(key);
        await io.sleep(KEYSTROKE_GAP_MS);
      }
    }
  }
  return { ok: true };
}

/** The response shape: the read without the keys, which are this side's business. */
export function publicRead(read: PaneQuestionRead): Exclude<PaneQuestionRead, { status: 'question' }> | {
  status: 'question';
  question: StructuredQuestion;
} {
  if (read.status !== 'question') return read;
  return { status: 'question', question: read.question };
}
