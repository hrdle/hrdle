import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { parseArgs } from '../../cli';
import { LanUsageError, lanExitCode } from '../lan';
import { formatSpeaker, parseSpeakerArgs } from '../speaker';

const body = (...argv: string[]) => {
  const command = parseSpeakerArgs(argv, () => ' from stdin\n');
  return command.kind === 'ask' ? command.body : command.kind;
};

describe('hrdle speaker', () => {
  test('keeps its flags apart from the server ones', () => {
    const options = parseArgs(['-p', '3999', 'speaker', 'say', 'status -p']);
    expect(options).toMatchObject({ command: 'speaker', port: 3999, lanArgs: ['say', 'status -p'] });
  });

  test('reads each command', () => {
    expect(body('play', 'a.mp3')).toEqual({ action: 'play', source: resolve('a.mp3'), title: undefined });
    expect(body('play', 'https://a.example/x', '--title', 'X')).toEqual({ action: 'play', source: 'https://a.example/x', title: 'X' });
    expect(body('say', 'hello there', '--lang', 'en')).toEqual({ action: 'say', text: 'hello there', lang: 'en' });
    expect(body('say', '-')).toMatchObject({ text: 'from stdin' });
    expect(body('say', '--', '-5 degrees')).toMatchObject({ text: '-5 degrees' });
    expect(body('volume', '40')).toEqual({ action: 'volume', percent: 40 });
    expect(body('pause')).toEqual({ action: 'pause' });
    expect(body()).toBe('help');
    expect(parseSpeakerArgs(['status', '--json'])).toMatchObject({ json: true });
  });

  test('refuses what it does not understand', () => {
    for (const bad of [['play'], ['play', 'a', 'b'], ['say', ' '], ['say', 'x'.repeat(4001)], ['volume', '101'], ['volume', 'up'], ['pause', 'x'], ['play', 'a', '--lang', 'ja'], ['louder']]) {
      expect(() => body(...bad)).toThrow(LanUsageError);
    }
  });

  test('says what the phone does, on lines of its own making', () => {
    expect(formatSpeaker({ state: 'playing', title: 'a\nb', live: false, positionMs: 61_000, durationMs: 3_723_000, volume: 40, speaking: true })).toEqual([
      'playing: a b (1:01 of 1:02:03)',
      'reading a text aloud',
      'volume 40%',
    ]);
    expect(formatSpeaker({ state: 'idle', title: null, live: false, volume: 0, speaking: false, error: 'cut' })).toEqual([
      'nothing is playing',
      'volume 0%',
      'the last one ended early: cut',
    ]);
    expect([lanExitCode('speaker-off'), lanExitCode('not-connected'), lanExitCode('cannot-play')]).toEqual([3, 4, 1]);
  });
});
