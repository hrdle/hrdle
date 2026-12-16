import { describe, expect, test } from 'bun:test';
import { programStatusOf } from '../program-status';

const shell = { name: 'zsh', pid: 10 };
/** `kimi` (20) in front of the pane's shell. */
const running = { foreground: { pid: 20 }, child: shell, ancestors: [{ pid: 10 }] };
const atPrompt = { foreground: { pid: 10 }, child: shell };
const record = (state: string, extra: Record<string, unknown> = {}) => ({
  state,
  app: 'kimi-code',
  effective_app: 'kimi-code',
  updated_at: '2026-12-16T00:00:01Z',
  owner: { pid: 20, name: 'kimi' },
  ...extra,
});

describe('programStatusOf', () => {
  test('an unknown program is described by its own report', () => {
    for (const state of ['idle', 'working', 'blocked'] as const) {
      expect(programStatusOf([record(state)], running)).toEqual({ app: 'kimi-code', status: state });
    }
    const finishedAt = Date.parse('2026-12-16T00:00:01Z');
    expect(programStatusOf([record('done')], running)).toEqual({ app: 'kimi-code', status: 'done', finishedAt });
  });

  test('work that ended in an error is over, and a state outside the specification is nothing', () => {
    expect(programStatusOf([record('error')], running)?.status).toBe('done');
    expect(programStatusOf([record('pondering')], running)).toBeUndefined();
    expect(programStatusOf([], running)).toBeUndefined();
  });

  test('what an exited program left behind is not a status', () => {
    expect(programStatusOf([record('done')], atPrompt)).toBeUndefined();
    expect(programStatusOf([record('done')], { ...running, foreground: { pid: 30 } })).toBeUndefined();
    expect(programStatusOf([record('done')], null)).toBeUndefined();
  });

  test('a program behind a wrapper still counts', () => {
    const wrapped = { foreground: { pid: 30 }, child: shell, ancestors: [{ pid: 20 }, { pid: 10 }] };
    expect(programStatusOf([record('working')], wrapped)?.status).toBe('working');
  });

  test("a record of the pane's own shell is left out, and so is one nobody owns", () => {
    expect(programStatusOf([record('done', { owner: { pid: 10, name: 'zsh' } })], atPrompt)).toBeUndefined();
    expect(programStatusOf([record('working', { owner: undefined })], atPrompt)).toBeUndefined();
  });

  test('a pane opened on the program itself has no shell to leave out', () => {
    const direct = { foreground: { pid: 20 }, child: { name: 'kimi', pid: 20 } };
    expect(programStatusOf([record('working')], direct)?.status).toBe('working');
  });

  test('a question anywhere outranks work, work outranks the rest, and then the root record speaks', () => {
    const root = (state: string) => record(state, { updated_at: '2026-12-16T00:00:01Z' });
    const child = (state: string) => record(state, { id: 'a1', app: undefined, updated_at: '2026-12-16T00:00:09Z' });
    expect(programStatusOf([root('working'), child('blocked')], running)?.status).toBe('blocked');
    expect(programStatusOf([root('working'), child('done')], running)?.status).toBe('working');
    expect(programStatusOf([root('done'), child('working')], running)?.status).toBe('working');
    expect(programStatusOf([root('idle'), child('done')], running)?.status).toBe('idle');
  });

  test('a program that gives no name goes by its process', () => {
    expect(programStatusOf([record('working', { app: undefined, effective_app: undefined })], running)?.app).toBe('kimi');
  });

  test("an agent's record is not a program's", () => {
    expect(programStatusOf([record('working', { app: 'claude-code', effective_app: 'claude-code' })], running)).toBeUndefined();
  });
});
