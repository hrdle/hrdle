/**
 * hrdle location - where the person's phone last was, for the main to read.
 *
 *   hrdle location          # ask the phone now: the position, how close, how old
 *   hrdle location --json   # the server's answer as it is
 *
 * The server asks the glasses app for a fix and waits up to 20 s. The app has
 * to be open on the phone with sharing switched on, so the answer may be the
 * last one it sent, or none, and says which.
 */

import { IDENTITY } from '../../../shared/identity';
import { localAuthHeaders, localUnauthorizedMessage } from './local-auth';

export interface LocationAnswer {
  sharing: boolean;
  /** Absent on a server that does not ask the phone. */
  request?: 'answered' | 'no-app' | 'timeout' | 'not-asked';
  location: {
    latitude: number;
    longitude: number;
    accuracy?: number;
    capturedAt: number;
    receivedAt: number;
    ageSeconds: number;
    stale: boolean;
  } | null;
}

function ago(seconds: number): string {
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 120) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

function localTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Why the answer is not a fix taken just now, when it is not. */
function unanswered(request: LocationAnswer['request']): string | null {
  if (request === 'no-app') return 'the glasses app is not open on the phone, so it could not be asked';
  if (request === 'timeout') return 'the phone gave no position within 20 s (no signal, or location access not allowed)';
  return null;
}

/** The lines `hrdle location` prints, and whether they answer the question. */
export function formatLocation(answer: LocationAnswer): { lines: string[]; found: boolean } {
  const fix = answer.location;
  const why = unanswered(answer.request);
  if (!answer.sharing) {
    return { found: false, lines: ["Location sharing is off. It is switched on in the glasses app's settings."] };
  }
  if (!fix) {
    return { found: false, lines: [`No location: ${why ?? 'the phone has not sent one'}.`] };
  }
  const accuracy = fix.accuracy !== undefined ? ` (within ${Math.round(fix.accuracy)} m)` : '';
  const lines = [
    `${fix.latitude.toFixed(6)}, ${fix.longitude.toFixed(6)}${accuracy}`,
    `taken ${localTime(fix.capturedAt)}, ${ago(fix.ageSeconds)}`,
  ];
  if (why) lines.push(`not current: ${why}; this is the last position it sent`);
  if (fix.stale) lines.push('stale: taken over 30 minutes ago, so the person may be elsewhere');
  return { found: true, lines };
}

export async function runLocation(options: { port: number; json?: boolean }): Promise<void> {
  // hrdle serves HTTPS on localhost with the certificate for its tailnet name.
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  let answer: LocationAnswer;
  try {
    const res = await fetch(`https://localhost:${options.port}/api/location`, {
      headers: await localAuthHeaders(),
    });
    if (res.status === 401) throw new Error(localUnauthorizedMessage());
    if (res.status === 404) throw new Error(`the server on port ${options.port} is older than this command`);
    if (!res.ok) throw new Error(`server returned ${res.status}`);
    answer = (await res.json()) as LocationAnswer;
  } catch (err) {
    console.error(`error: cannot read the location from ${IDENTITY.productName}: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
  if (options.json) {
    console.log(JSON.stringify(answer, null, 2));
    return;
  }
  const { lines, found } = formatLocation(answer);
  for (const line of lines) console.log(line);
  if (!found) process.exit(1);
}
