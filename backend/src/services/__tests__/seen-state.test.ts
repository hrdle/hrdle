import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SeenState, workingBlockOf } from '../seen-state';

const FINISH = Date.parse('2026-12-17T01:23:43.418+09:00');
const DAY = 24 * 60 * 60 * 1000;

let dir: string;
let file: string;
let opened: SeenState[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seen-state-'));
  file = join(dir, 'seen.json');
  opened = [];
});
afterEach(async () => {
  // The path is asked for as a save is written, so one still waiting would
  // land in the next test's file.
  await Promise.all(opened.map((s) => s.saved()));
  rmSync(dir, { recursive: true, force: true });
});

const pane = (blockId: string, finishedAt?: number) => ({ blockId, finishedAt });
const session = (...panes: Array<ReturnType<typeof pane>>) => [{ blocks: panes as never }];
const open = () => {
  const seen = new SeenState(() => file);
  opened.push(seen);
  return seen;
};

describe('SeenState', () => {
  test('a finish is unseen until its pane has been on a screen', () => {
    const seen = open();
    expect(seen.settle(session(pane('a', FINISH)), new Set(), FINISH + 1000)).toBe(false);
    expect(seen.isSeen(pane('a', FINISH))).toBe(false);
    expect(seen.settle(session(pane('a', FINISH)), new Set(['a']), FINISH + 2000)).toBe(true);
    expect(seen.isSeen(pane('a', FINISH))).toBe(true);
  });

  test('only the pane that was shown is seen, not the others of its session', () => {
    const seen = open();
    seen.settle(session(pane('a', FINISH), pane('b', FINISH)), new Set(['b']), FINISH + 1000);
    expect([seen.isSeen(pane('a', FINISH)), seen.isSeen(pane('b', FINISH))]).toEqual([false, true]);
  });

  test('the next finish is unseen again, however soon it comes', () => {
    const seen = open();
    seen.settle(session(pane('a', FINISH)), new Set(['a']), FINISH + 1000);
    seen.noteWork('a');
    expect(seen.isSeen(pane('a', FINISH + 5000))).toBe(false);
    // What was seen stays seen: a background task of its own ends and leaves the same record.
    expect(seen.isSeen(pane('a', FINISH))).toBe(true);
  });

  test('the summary Claude Code adds a moment later is the same finish', () => {
    const seen = open();
    seen.settle(session(pane('a', FINISH)), new Set(['a']), FINISH + 100);
    expect(seen.isSeen(pane('a', FINISH + 1327))).toBe(true);
  });

  test('a turn nobody witnessed, the server being down, is a new finish', () => {
    const seen = open();
    seen.settle(session(pane('a', FINISH)), new Set(['a']), FINISH + 100);
    expect(seen.isSeen(pane('a', FINISH + 10 * 60_000))).toBe(false);
  });

  test('a finish after the person left is not one they saw', () => {
    const seen = open();
    expect(seen.settle(session(pane('a', FINISH)), new Set(['a']), FINISH - 1)).toBe(false);
    expect(seen.isSeen(pane('a', FINISH))).toBe(false);
  });

  test('survives a restart, and so does having worked since', async () => {
    const before = open();
    before.settle(session(pane('a', FINISH), pane('b', FINISH)), new Set(['a', 'b']), FINISH + 1000);
    before.noteWork('b');
    await before.saved();
    const after = open();
    expect(after.isSeen(pane('a', FINISH))).toBe(true);
    expect(after.isSeen(pane('b', FINISH + 5000))).toBe(false);
  });

  test('a file that cannot be read is nothing seen, not a failure', () => {
    writeFileSync(file, '{"a": {"at"');
    expect(open().isSeen(pane('a', FINISH))).toBe(false);
  });

  test('a block missing from one list is remembered, and one gone for a day is not', () => {
    const seen = open();
    seen.settle(session(pane('a', FINISH)), new Set(['a']), FINISH + 1000);
    seen.settle([], new Set(), FINISH + 2000);
    expect(seen.isSeen(pane('a', FINISH))).toBe(true);
    seen.settle(session(pane('a', FINISH)), new Set(), FINISH + 2 * DAY);
    expect(seen.isSeen(pane('a', FINISH))).toBe(true);
    seen.settle([], new Set(), FINISH + 2 * DAY);
    expect(seen.isSeen(pane('a', FINISH))).toBe(false);
  });
});

describe('workingBlockOf', () => {
  const ev = (state: string) => ({ type: 'block_event', name: 'program_status_changed', blockId: 'a', payload: { record: { state } } });

  test('work and a question start something new; a finish or a rest does not', () => {
    expect(['working', 'blocked', 'done', 'idle'].map((s) => workingBlockOf(ev(s)))).toEqual(['a', 'a', undefined, undefined]);
    expect(workingBlockOf({ type: 'session_created', payload: {} })).toBeUndefined();
  });
});
