/**
 * hrdle alert - a notification on the phone that interrupts, for an agent to
 * reach a person who is looking at neither a screen nor the glasses app.
 *
 * It exits 0 only once Android lists the notification as shown. Exit codes are
 * those of `hrdle lan`.
 */

import { readFileSync } from 'node:fs';
import { IDENTITY } from '../../../shared/identity';
import { type AlertCommand, type AlertResult, LAN_LIMITS } from '../../../shared/lan';
import { LanUsageError, lanCaller, line } from './lan';

const BIN = IDENTITY.binaryName;

export const ALERT_USAGE = `Show a notification on the phone, with sound and vibration, its screen locked or
not, through the ${IDENTITY.productName} companion app. The app has to be paired, with LAN
access and alerts both switched on in it.

  ${BIN} alert TEXT [--title TEXT]      "-" reads the text from standard input

--json prints the answer as it is. Another server's port goes first:
${BIN} -p 3457 alert "Get off at the next stop"

A text is at most ${LAN_LIMITS.alert.text} characters, a title ${LAN_LIMITS.alert.title}. The Even app passes it on to
the glasses when notifications from the companion app are allowed in it.

Exit codes: 0 shown on the phone, 1 failed, 2 usage, 3 alerts are switched off in
the app or not allowed by Android, 4 phone not connected
`;

export type AlertCliCommand = { kind: 'help' } | { kind: 'ask'; json: boolean; body: AlertCommand };

export function parseAlertArgs(argv: string[], stdin: () => string = () => readFileSync(0, 'utf-8')): AlertCliCommand {
  const words: string[] = [];
  let title: string | undefined;
  let json = false;
  let onlyWords = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (onlyWords || arg === '-' || !arg.startsWith('-')) words.push(arg);
    else if (arg === '--') onlyWords = true;
    else if (arg === '--help') return { kind: 'help' };
    else if (arg === '--json') json = true;
    else if (arg === '--title') {
      title = argv[++i]?.trim();
      if (!title) throw new LanUsageError('--title takes a value');
      if (title.length > LAN_LIMITS.alert.title) throw new LanUsageError(`a title is at most ${LAN_LIMITS.alert.title} characters`);
    } else throw new LanUsageError(`unknown option: ${arg}`);
  }
  if (argv.length === 0) return { kind: 'help' };
  if (words.length !== 1) throw new LanUsageError('alert takes one text, in quotes');
  const text = (words[0] === '-' && !onlyWords ? stdin() : words[0]).trim();
  if (!text) throw new LanUsageError('there is no text to show');
  if (text.length > LAN_LIMITS.alert.text) throw new LanUsageError(`a text is at most ${LAN_LIMITS.alert.text} characters`);
  return { kind: 'ask', json, body: { title, text } };
}

const MUTED: Record<string, string> = {
  dnd: 'Do Not Disturb is on',
  silent: 'the phone is set to silent',
  channel: 'its alerts are turned down in the notification settings of Android',
};

export function formatAlert({ muted }: AlertResult): string[] {
  return [
    'shown on the phone',
    ...muted.map((m) => `warning: it may go unnoticed: ${MUTED[m] ?? line(m)}`),
  ];
}

export async function runAlert(argv: string[], port: number): Promise<void> {
  let command: AlertCliCommand;
  try {
    command = parseAlertArgs(argv);
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : err}`);
    console.error(`Help: ${BIN} alert`);
    process.exit(2);
  }
  if (command.kind === 'help') {
    console.log(ALERT_USAGE);
    return;
  }
  const result = await lanCaller(port)<AlertResult>('POST', '/alert', command.body);
  for (const l of command.json ? [JSON.stringify(result, null, 2)] : formatAlert(result)) console.log(l);
}
