/**
 * hrdle location - where the person's phone is, for the main to read.
 *
 *   hrdle location          # ask the phone now: the position, how close, how old
 *   hrdle location --json   # the server's answer as it is
 *
 * The server asks the companion app, then the glasses app. When neither
 * answers, what is printed is the last position the glasses app sent, or none,
 * with what stood in the way of each.
 */

import { IDENTITY } from '../../../shared/identity';
import type { CompanionOutcome, GlassesOutcome, LocationAnswer } from '../routes/location';
import { localAuthHeaders, localUnauthorizedMessage } from './local-auth';

export function ago(seconds: number): string {
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 120) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

export function localTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const COMPANION: Partial<Record<CompanionOutcome, string>> = {
  'not-asked': 'not asked',
  'not-paired': 'not paired with this server',
  'not-connected': 'not connected (is LAN access switched on in it, and the phone online?)',
  disconnected: 'the connection to the phone was lost',
  busy: 'busy with other requests',
  timeout: 'the phone did not answer in time',
  invalid: 'too old to give the location; it needs an update',
  'location-off': 'location sharing is off; it is switched on in the app',
  'location-denied': 'Android does not let it use the location; it is allowed in the app',
  'location-background': 'Android withholds the location until the app is opened once on the phone',
  'no-location': "the phone found no position (no signal, or the phone's location is off)",
};

const GLASSES: Record<GlassesOutcome, string> = {
  answered: 'answered',
  'not-asked': 'not asked',
  'sharing-off': "location sharing is off; it is switched on in the app's settings",
  'no-app': 'not open on the phone',
  timeout: 'no position within 20 s (no signal, or location access not allowed)',
};

/** The lines `hrdle location` prints, and whether they answer the question. */
export function formatLocation(answer: LocationAnswer): { lines: string[]; found: boolean } {
  const fix = answer.location;
  const why = [
    `companion app: ${COMPANION[answer.companion] ?? answer.companion}`,
    `glasses app: ${GLASSES[answer.glasses]}`,
  ];
  if (!fix) return { found: false, lines: ['No location: neither app on the phone gave one.', ...why] };
  const accuracy = fix.accuracy !== undefined ? ` (within ${Math.round(fix.accuracy)} m)` : '';
  // An app that says nothing of the speed is not one standing still.
  const speed = fix.speed !== undefined ? `, moving at ${Math.round(fix.speed * 3.6)} km/h` : '';
  const lines = [
    `${fix.latitude.toFixed(6)}, ${fix.longitude.toFixed(6)}${accuracy}${speed}`,
    `taken ${localTime(fix.capturedAt)}, ${ago(fix.ageSeconds)}, from the ${fix.source} app`,
  ];
  if (!answer.current) lines.push('not current: neither app answered now; this is the last position sent', ...why);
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
