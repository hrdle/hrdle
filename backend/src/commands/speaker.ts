/**
 * hrdle speaker - sound from the phone, for an agent to play.
 *
 * Exit codes are those of `hrdle lan`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { IDENTITY } from '../../../shared/identity';
import { LAN_LIMITS, type SpeakerCommand, type SpeakerState } from '../../../shared/lan';
import { LanUsageError, lanCaller, line } from './lan';

const BIN = IDENTITY.binaryName;

export const SPEAKER_USAGE = `Play sound on the phone, its screen locked or not, through the
${IDENTITY.productName} companion app. The app has to be paired, with LAN access and
sound both switched on in it.

  ${BIN} speaker play FILE|URL          An audio file on this machine, or a web
       [--title TEXT]                   radio or audio file by its address
  ${BIN} speaker say TEXT               Read a text aloud with the phone's own voice,
       [--lang ja]                      over what plays, which goes on afterwards.
                                        "-" reads the text from standard input
  ${BIN} speaker pause | resume | stop  pause and stop also end a text being read
  ${BIN} speaker volume N               The phone's media volume, 0 to 100
  ${BIN} speaker status

--json prints the answer as it is. Another server's port goes first:
${BIN} -p 3457 speaker status

Playing replaces what played before. Web pages, video and HLS (.m3u8) are not
played. A text is at most ${LAN_LIMITS.speaker.text} characters.

Exit codes: 0 done, 1 failed, 2 usage, 3 sound is switched off in the app,
4 phone not connected
`;

export type SpeakerCliCommand = { kind: 'help' } | { kind: 'ask'; json: boolean; body: SpeakerCommand };

export function parseSpeakerArgs(argv: string[], stdin: () => string = () => readFileSync(0, 'utf-8')): SpeakerCliCommand {
  const [sub, ...rest] = argv;
  if (!sub || sub === 'help' || sub === '--help') return { kind: 'help' };
  const words: string[] = [];
  const options: Record<string, string> = {};
  let json = false;
  let onlyWords = false;
  const option = { play: '--title', say: '--lang' }[sub];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (onlyWords || arg === '-' || !arg.startsWith('-')) words.push(arg);
    else if (arg === '--') onlyWords = true;
    else if (arg === '--help') return { kind: 'help' };
    else if (arg === '--json') json = true;
    else if (arg === option) {
      const value = rest[++i];
      if (value === undefined) throw new LanUsageError(`${arg} takes a value`);
      options[arg] = value;
    } else throw new LanUsageError(`unknown option: ${arg}`);
  }
  const ask = (body: SpeakerCommand): SpeakerCliCommand => ({ kind: 'ask', json, body });
  const only = (what: string) => {
    if (words.length !== 1) throw new LanUsageError(`${sub} takes ${what}`);
    return words[0];
  };
  switch (sub) {
    case 'play': {
      const source = only('one file or URL');
      return ask({
        action: 'play',
        source: /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ? source : resolve(source),
        title: options['--title'],
      });
    }
    case 'say': {
      const given = only('one text, in quotes');
      const text = (given === '-' ? stdin() : given).trim();
      if (!text) throw new LanUsageError('there is no text to say');
      if (text.length > LAN_LIMITS.speaker.text) throw new LanUsageError(`a text is at most ${LAN_LIMITS.speaker.text} characters`);
      return ask({ action: 'say', text, lang: options['--lang'] });
    }
    case 'volume': {
      const percent = only('a number from 0 to 100');
      if (!/^\d{1,3}$/.test(percent) || Number(percent) > 100) throw new LanUsageError('volume takes a number from 0 to 100');
      return ask({ action: 'volume', percent: Number(percent) });
    }
    case 'pause':
    case 'resume':
    case 'stop':
    case 'status':
      if (words.length) throw new LanUsageError(`unexpected argument: ${words[0]}`);
      return ask({ action: sub });
    default:
      throw new LanUsageError(`unknown subcommand: ${sub}`);
  }
}

function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const minutes = Math.floor(s / 60);
  return minutes < 60 ? `${minutes}:${pad(s % 60)}` : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(s % 60)}`;
}

export function formatSpeaker(s: SpeakerState): string[] {
  const state = {
    idle: 'nothing is playing',
    loading: 'loading',
    playing: 'playing',
    waiting: 'waiting while a call, another app or a text being read has the sound',
    paused: 'paused',
  }[s.state];
  const at =
    s.positionMs === undefined || s.live
      ? ''
      : ` (${clock(s.positionMs)}${s.durationMs === undefined ? '' : ` of ${clock(s.durationMs)}`})`;
  return [
    s.title === null ? state : `${state}: ${line(s.title)}${at}`,
    ...(s.speaking ? ['reading a text aloud'] : []),
    `volume ${s.volume}%`,
    ...(s.error ? [`the last one ended early: ${line(s.error)}`] : []),
  ];
}

export async function runSpeaker(argv: string[], port: number): Promise<void> {
  let command: SpeakerCliCommand;
  try {
    command = parseSpeakerArgs(argv);
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : err}`);
    console.error(`Help: ${BIN} speaker`);
    process.exit(2);
  }
  if (command.kind === 'help') {
    console.log(SPEAKER_USAGE);
    return;
  }
  const state = await lanCaller(port)<SpeakerState>('POST', '/speaker', command.body);
  for (const l of command.json ? [JSON.stringify(state, null, 2)] : formatSpeaker(state)) console.log(l);
}
