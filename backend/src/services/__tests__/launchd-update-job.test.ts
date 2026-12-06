import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jobIsRunning, reregisterUpdateJobOnce } from '../launchd-update-job';

const BIN = '/Users/me/bin/hrdle';
let dir: string;
let plistPath: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'launchd-'));
  plistPath = join(dir, 'update.plist');
  await writeFile(plistPath, `<plist><array><string>${BIN}</string><string>update</string></array></plist>`);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function fakeRun(printOutput: string, printExit = 0) {
  const calls: string[][] = [];
  const run = (args: string[]) => {
    calls.push(args);
    if (args[1] === 'print') return { exitCode: printExit, stdout: printOutput };
    return { exitCode: 0, stdout: '' };
  };
  return { calls, run };
}

describe('re-registering the update job', () => {
  it('boots the job out and in again when it is not running', () => {
    const { calls, run } = fakeRun('\tstate = not running\n\tproperties = inferred program | needs LWCR update\n');

    expect(reregisterUpdateJobOnce({ run, plistPath, uid: 501, execPath: BIN })).toBe(true);
    expect(calls.map((c) => c[1])).toEqual(['print', 'bootout', 'bootstrap']);
    expect(calls[2]).toEqual(['launchctl', 'bootstrap', 'gui/501', plistPath]);
  });

  it('waits while the job runs, since booting it out would kill the update', () => {
    const { calls, run } = fakeRun('\tstate = running\n');

    expect(reregisterUpdateJobOnce({ run, plistPath, uid: 501, execPath: BIN })).toBe(false);
    expect(calls.map((c) => c[1])).toEqual(['print']);
  });

  it('registers a job launchd does not know', () => {
    const { calls, run } = fakeRun('', 113);

    expect(reregisterUpdateJobOnce({ run, plistPath, uid: 501, execPath: BIN })).toBe(true);
    expect(calls.map((c) => c[1])).toEqual(['print', 'bootout', 'bootstrap']);
  });

  it('does nothing without a plist, as on an install without auto update', () => {
    const { calls, run } = fakeRun('');

    expect(reregisterUpdateJobOnce({ run, plistPath: join(dir, 'missing.plist'), uid: 501, execPath: BIN })).toBe(true);
    expect(calls).toEqual([]);
  });

  it('leaves the job alone when another hrdle is the one starting', () => {
    const { calls, run } = fakeRun('\tstate = not running\n');

    expect(reregisterUpdateJobOnce({ run, plistPath, uid: 501, execPath: '/tmp/test/hrdle' })).toBe(true);
    expect(calls).toEqual([]);
  });

  it('reads the job state, not a nested one', () => {
    expect(jobIsRunning('\tstate = running\n')).toBe(true);
    expect(jobIsRunning('\tstate = not running\n\t\tstate = active\n')).toBe(false);
    expect(jobIsRunning('\tstate = waiting\n\t\tstate = running\n')).toBe(false);
  });
});
