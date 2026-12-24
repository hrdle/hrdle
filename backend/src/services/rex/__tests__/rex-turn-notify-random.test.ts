import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { rexBackend } from '../../backend/rex';
import { programStatusOf } from '../program-status';
import { agentOfApp } from '../rex-ids';
import { rexClient, type RexEvent } from '../rex-client';
import { startRexTurnNotify } from '../rex-turn-notify';
import { randomCases, randomSource, shrink } from './random';

/**
 * Status reports in random orders and at random moments, checked against what
 * a notification promises rather than against expected output.
 *
 * Only promises somebody made are checked:
 * - a `done` or a question followed by something else within the second is not
 *   announced
 * - a question replaced by another, with other words and no work between them,
 *   is announced again
 * - only OpenCode's `idle` after `working` is a finished turn; any other
 *   agent's is one the person stopped
 * - an agent's subtasks are reported like the agent itself; a program's are
 *   not reported at all
 */

const SETTLE_MS = 1000;
const APPS = ['claude-code', 'codex', 'opencode', 'sakana-code', 'antigravity', 'some-build'] as const;
const STATES = ['idle', 'working', 'blocked', 'done', 'error'] as const;

type App = (typeof APPS)[number];
type State = (typeof STATES)[number];
type Step =
  | { do: 'report'; state: State; pid: number; msg?: string; subtask?: boolean }
  | { do: 'wait'; ms: number }
  // The program exits: Rex drops its `working` and `blocked`, and keeps the rest.
  | { do: 'exit' };
type Note = { kind: 'done' | 'blocked'; words?: string; at: number };

const isProgram = (app: App) => app === 'some-build';

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

async function play(app: App, steps: Step[]): Promise<Note[]> {
  const start = Date.now();
  const records = new Map<string, Record<string, unknown> & { state: State; owner: { pid: number; name: string } }>();
  const notes: Note[] = [];
  let firedAt = 0;
  let reports = 0;
  const list = spyOn(rexBackend, 'listSessions').mockImplementation((async () => {
    firedAt = Date.now() - start;
    const all = [...records.values()];
    const agent = agentOfApp(app);
    const foreground = all.at(-1)?.owner;
    const programStatus = agent ? undefined : programStatusOf(all as never, { foreground, ancestors: all.map((r) => r.owner) } as never);
    return [{ id: 's1', name: 's1', blocks: [{ blockId: 'b1', agent, path: '/w', programStatus }] }];
  }) as never);
  const stop = startRexTurnNotify(async (body) => {
    const words = (body.turn_summary as string | undefined)?.match(/\bm\d+\b/)?.[0];
    notes.push({ kind: body.hook_event_name === 'Stop' ? 'done' : 'blocked', words, at: firedAt });
  });
  try {
    for (const step of steps) {
      if (step.do === 'wait') {
        jest.advanceTimersByTime(step.ms);
        for (let i = 0; i < 8; i++) await Promise.resolve();
      } else if (step.do === 'exit') {
        for (const [id, r] of records) if (r.state === 'working' || r.state === 'blocked') records.delete(id);
      } else {
        const id = step.subtask ? 'sub' : '';
        const record = {
          ...(id ? { id } : {}),
          app,
          effective_app: app,
          state: step.state,
          msg: step.msg,
          updated_at: String(++reports).padStart(6, '0'),
          owner: { pid: step.pid, name: 'p' },
        };
        records.delete(id);
        records.set(id, record);
        const event: RexEvent = { type: 'block_event', name: 'program_status_changed', sessionId: 's1', blockId: 'b1', payload: { record } };
        (rexClient as unknown as { emit(ev: RexEvent): void }).emit(event);
      }
    }
  } finally {
    stop();
    list.mockRestore();
  }
  return notes;
}

/**
 * Consecutive reports of one state: a repeat adds words, not news. A question
 * whose words change to other words is another question, and a run of its own.
 */
interface Run {
  key: string;
  state: State;
  reports: Array<{ at: number; msg?: string }>;
  exits: number[];
  words?: string;
}

function runsOf(app: App, steps: Step[]): Run[] {
  const runs: Run[] = [];
  let now = 0;
  for (const step of steps) {
    const current = runs.at(-1);
    if (step.do === 'wait') now += step.ms;
    else if (step.do === 'exit') current?.exits.push(now);
    else if (!step.subtask || !isProgram(app)) {
      const failedTurn = step.state === 'error' && (isProgram(app) || app === 'codex' || app === 'sakana-code' || app === 'antigravity');
      const state = failedTurn ? 'done' : step.state;
      const key = isProgram(app) ? `${state}@${step.pid}` : state;
      const report = { at: now, msg: step.msg };
      const anotherQuestion = state === 'blocked' && !!current?.words && !!step.msg && step.msg !== current.words;
      if (current?.key === key && !anotherQuestion) {
        current.reports.push(report);
        if (state === 'blocked' && step.msg) current.words = step.msg;
      } else runs.push({ key, state, reports: [report], exits: [], words: state === 'blocked' ? step.msg : undefined });
    }
  }
  return runs;
}

function brokenPromise(app: App, steps: Step[], notes: Note[]): string | null {
  const runs = runsOf(app, steps);
  const notesOf = new Map<Run, Note[]>();

  for (const note of notes) {
    const i = runs.findLastIndex((r) => r.reports[0].at < note.at);
    const run = runs[i];
    const opencodeEnd = app === 'opencode' && run?.state === 'idle' && runs[i - 1]?.state === 'working';
    if (!run || !(run.state === note.kind || (note.kind === 'done' && opencodeEnd))) return `said "${note.kind}" when it was not`;
    if (note.at < run.reports[0].at + SETTLE_MS) return 'did not wait for the summary';
    const asked = run.reports.findLast((r) => r.at < note.at)?.at ?? 0;
    if (isProgram(app) && note.kind === 'blocked' && run.exits.some((at) => at > asked && at < note.at)) return 'announced a question that was gone';
    const earlier = notesOf.get(run) ?? [];
    if (earlier.some((n) => n.words === note.words && !run.exits.some((at) => at >= n.at && at <= note.at))) return 'said the same thing twice';
    notesOf.set(run, [...earlier, note]);
    if (run.state !== 'idle' && earlier.length === 0) {
      const words = run.reports.filter((r) => r.at < note.at && r.msg).at(-1)?.msg;
      if (words !== note.words) return 'lost the words';
    }
  }

  for (const [i, run] of runs.entries()) {
    const opencodeEnd = app === 'opencode' && run.state === 'idle' && runs[i - 1]?.state === 'working';
    if (run.state !== 'done' && run.state !== 'blocked' && !opencodeEnd) continue;
    const { reports } = run;
    const settled = reports.find((r, j) => (reports[j + 1]?.at ?? Number.POSITIVE_INFINITY) >= r.at + SETTLE_MS);
    const due = (settled?.at ?? 0) + SETTLE_MS;
    const exitEndsIt = !(isProgram(app) && run.state === 'done');
    const until = Math.min(runs[i + 1]?.reports[0].at ?? Number.POSITIVE_INFINITY, (exitEndsIt ? run.exits[0] : undefined) ?? Number.POSITIVE_INFINITY);
    if (due <= until && !notesOf.get(run)?.some((n) => n.at <= due)) return `never said "${run.state}"`;
  }
  return null;
}

const text = (s: Step) =>
  s.do === 'wait' ? `${s.ms}ms` : s.do === 'exit' ? 'exit' : `${s.subtask ? 'subtask ' : ''}${s.state}@${s.pid}${s.msg ? `(${s.msg})` : ''}`;

test('notifications keep their promises whatever order the reports come in', async () => {
  const { below, pick } = randomSource();
  const randomSteps = (app: App): Step[] => {
    const steps: Step[] = [];
    for (let n = 3 + below(12); n > 0; n--) {
      const kind = below(20);
      if (kind === 0) steps.push({ do: 'exit' });
      else if (kind < 7) steps.push({ do: 'wait', ms: pick([1, 400, 999, 1000, 5000, 60_000]) });
      else {
        const msg = below(2) ? `m${below(5)}` : undefined;
        if (below(5) === 0) steps.push({ do: 'report', state: pick(['idle', 'working', 'done', 'error'] as const), pid: 20, msg, subtask: true });
        else steps.push({ do: 'report', state: pick(STATES), pid: isProgram(app) ? 20 + below(2) : 20, msg });
        if (below(2)) steps.push({ do: 'wait', ms: pick([1, 30, 400, 999]) });
      }
    }
    return steps;
  };
  const check = async (app: App, steps: Step[]) => {
    const all: Step[] = [...steps, { do: 'wait', ms: 5000 }];
    return brokenPromise(app, all, await play(app, all));
  };

  for (let i = randomCases(10_000); i > 0; i--) {
    const app = pick(APPS);
    const steps = randomSteps(app);
    const broken = await check(app, steps);
    if (!broken) continue;
    const least = await shrink(steps, async (s) => (await check(app, s)) === broken);
    expect(`${app} ${broken}: ${least.map(text).join(' -> ')}`).toBe('');
  }
}, 120_000);
