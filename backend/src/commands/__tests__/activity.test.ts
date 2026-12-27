import { describe, expect, test } from 'bun:test';
import { parseArgs } from '../../cli';
import { activityFailure, formatActivity } from '../activity';

const NOW = 1_700_001_200_000;
const changes = [
  { activity: 'walking' as const, at: NOW - 900_000 },
  { activity: 'vehicle' as const, at: NOW - 600_000 },
];
const current = { activity: 'vehicle' as const, since: NOW - 600_000 };

describe('formatActivity', () => {
  test('prints the activity, since when, how sure, and what came before', () => {
    const out = formatActivity({ current, guess: { activity: 'vehicle', confidence: 87 }, changes }, NOW);
    expect(out.found).toBe(true);
    expect(out.lines[0]).toMatch(/^in a vehicle since .+ \(10 min ago\)$/);
    expect(out.lines[1]).toBe('checked now: in a vehicle, 87% sure');
    expect(out.lines[2]).toBe('before that:');
    expect(out.lines[3]).toEndWith('walking');
    expect(out.lines).toHaveLength(4);
  });

  test('says when nothing fresh was read', () => {
    expect(formatActivity({ current, changes }, NOW).lines[1]).toStartWith('not checked now');
  });

  test('a guess without a known change does not claim a time', () => {
    const out = formatActivity({ guess: { activity: 'still', confidence: 100 }, changes: [] }, NOW);
    expect(out.found).toBe(true);
    expect(out.lines[1]).toStartWith('since when is not known');
  });

  test('the accelerometer alone comes with the reason for the rest', () => {
    const accel = { samples: 250, durationMs: 5000, mean: 9.8, rms: 0.456, peak: 2 };
    const out = formatActivity({ changes: [], accel, missing: 'activity-denied' }, NOW);
    expect(out.found).toBe(true);
    expect(out.lines[0]).toContain('Android does not let');
    expect(out.lines[1]).toBe('accelerometer over 5 s: shaking 0.46 m/s2 (rms), 2.00 at most, 250 samples');
  });

  test('nothing at all is no answer', () => {
    expect(formatActivity({ changes: [] }, NOW).found).toBe(false);
  });
});

test('a failure is named in words, one without words by its message', () => {
  expect(activityFailure('activity-off', 'x')).toContain('switched on in the companion app');
  expect(activityFailure('invalid', 'x')).toContain('too old');
  expect(activityFailure('timeout', 'the phone did not answer in time')).toBe('the phone did not answer in time');
});

test('the command line', () => {
  expect(parseArgs(['activity', '--accel', '5', '--json'])).toMatchObject({ command: 'activity', accelSeconds: 5, json: true });
});
