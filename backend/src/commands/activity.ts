/**
 * hrdle activity - how the person is moving, for the main to read.
 *
 *   hrdle activity              # the activity, since when, how sure, what came before
 *   hrdle activity --accel 5    # and how much the phone is shaken, over 5 seconds
 *   hrdle activity --json       # the server's answer as it is
 *
 * Exit codes are those of `hrdle lan`; 4 is a phone that is not connected.
 */

import { IDENTITY } from '../../../shared/identity';
import type { LanActivity, PhoneActivity } from '../../../shared/lan';
import { lanExitCode } from './lan';
import { localAuthHeaders, localUnauthorizedMessage } from './local-auth';
import { ago, localTime } from './location';

const NAMES: Record<PhoneActivity, string> = {
  still: 'still',
  walking: 'walking',
  running: 'running',
  cycling: 'cycling',
  vehicle: 'in a vehicle',
  'on-foot': 'on foot',
  unknown: 'unknown',
};

const REASONS: Record<string, string> = {
  'not-connected': 'the companion app is not connected (is LAN access switched on in it, and the phone online?)',
  invalid: 'the companion app is too old to give the activity; it needs an update',
  'activity-off': 'activity sharing is off; it is switched on in the companion app',
  'activity-denied': 'Android does not let the companion app know the activity; it is allowed in the app',
  'no-activity': 'the phone has not told the activity yet',
};

export function activityFailure(code: string | undefined, message: string | undefined): string {
  return (code && REASONS[code]) || message || 'the phone gave no answer';
}

const SHOWN_CHANGES = 5;

/** The lines `hrdle activity` prints, and whether they answer the question. */
export function formatActivity(answer: LanActivity, now: number): { lines: string[]; found: boolean } {
  const { current, guess, changes, accel, missing } = answer;
  const lines: string[] = [];
  if (current) {
    const seconds = Math.max(0, Math.floor((now - current.since) / 1000));
    lines.push(`${NAMES[current.activity]} since ${localTime(current.since)} (${ago(seconds)})`);
  }
  if (guess) {
    lines.push(`checked now: ${NAMES[guess.activity]}, ${Math.round(guess.confidence)}% sure`);
    if (!current) lines.push('since when is not known: no change has been reported since the app began listening');
  } else if (current) {
    lines.push('not checked now: the phone gave no fresh reading, so how sure this is is not known');
  }
  if (!current && !guess) lines.push(`No activity: ${activityFailure(missing ?? 'no-activity', undefined)}.`);
  const before = (current ? changes.slice(0, -1) : changes).slice(-SHOWN_CHANGES).reverse();
  if (before.length > 0) lines.push('before that:', ...before.map((c) => `  ${localTime(c.at)}  ${NAMES[c.activity]}`));
  if (accel) {
    const seconds = Math.round(accel.durationMs / 100) / 10;
    lines.push(
      `accelerometer over ${seconds} s: shaking ${accel.rms.toFixed(2)} m/s2 (rms), ${accel.peak.toFixed(2)} at most, ${accel.samples} samples`,
    );
  }
  return { lines, found: !!(current || guess || accel) };
}

export async function runActivity(options: { port: number; json?: boolean; accelSeconds?: number }): Promise<void> {
  // hrdle serves HTTPS on localhost with the certificate for its tailnet name.
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  const query = options.accelSeconds ? `?accelMs=${Math.round(options.accelSeconds * 1000)}` : '';
  let res: Response;
  try {
    res = await fetch(`https://localhost:${options.port}/api/lan/activity${query}`, { headers: await localAuthHeaders() });
  } catch (err) {
    console.error(`error: cannot reach ${IDENTITY.productName} on port ${options.port}: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
  if (!res.ok) {
    const failure = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
    if (res.status === 401) console.error(`error: ${localUnauthorizedMessage()}`);
    else if (res.status === 404 && !failure.code) console.error(`error: the server on port ${options.port} is older than this command`);
    else console.error(`error: ${activityFailure(failure.code, failure.error)}${failure.code ? ` (${failure.code})` : ''}`);
    // `invalid` is the app not knowing the request, and not a wrong command line.
    process.exit(failure.code === 'invalid' ? 1 : lanExitCode(failure.code));
  }
  const answer = (await res.json()) as LanActivity;
  const { lines, found } = formatActivity(answer, Date.now());
  for (const line of options.json ? [JSON.stringify(answer, null, 2)] : lines) console.log(line);
  if (!found) process.exit(1);
}
