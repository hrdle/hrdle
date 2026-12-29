import { describe, expect, test } from 'bun:test';
import { parseArgs } from '../../cli';
import { formatAlert, parseAlertArgs } from '../alert';
import { LanUsageError, lanExitCode } from '../lan';

const body = (...argv: string[]) => {
  const command = parseAlertArgs(argv, () => ' from stdin\n');
  return command.kind === 'ask' ? command.body : command.kind;
};

describe('hrdle alert', () => {
  test('keeps its flags apart from the server ones', () => {
    expect(parseArgs(['-p', '3999', 'alert', 'x', '--title', '-p'])).toMatchObject({
      command: 'alert',
      port: 3999,
      lanArgs: ['x', '--title', '-p'],
    });
  });

  test('reads a text and its title', () => {
    expect(body('Get off', '--title', 'Train')).toEqual({ title: 'Train', text: 'Get off' });
    expect(body('-')).toEqual({ title: undefined, text: 'from stdin' });
    expect(body('--', '-5 degrees')).toMatchObject({ text: '-5 degrees' });
    expect(body()).toBe('help');
    expect(parseAlertArgs(['x', '--json'])).toMatchObject({ json: true });
  });

  test('refuses what it does not understand', () => {
    for (const bad of [[' '], ['a', 'b'], ['--json'], ['x', '--title'], ['x', '--loud'], ['x'.repeat(1001)], ['x', '--title', 'x'.repeat(101)]]) {
      expect(() => body(...bad)).toThrow(LanUsageError);
    }
  });

  test('says when it may go unnoticed, and exits by what stopped it', () => {
    expect(formatAlert({ muted: [] })).toEqual(['shown on the phone']);
    expect(formatAlert({ muted: ['dnd', 'new'] }).slice(1)).toEqual([
      'warning: it may go unnoticed: Do Not Disturb is on',
      'warning: it may go unnoticed: new',
    ]);
    expect(['alert-off', 'alert-denied', 'not-connected', 'unknown-outcome', 'app-too-old'].map(lanExitCode)).toEqual([3, 3, 4, 1, 1]);
  });
});
