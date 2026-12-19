/**
 * Where the wearer's phone last was, as the glasses app reported it.
 *
 * The phone's position reaches nothing else on this machine: the glasses app
 * is the one program that runs on the phone and talks to this server, and only
 * while it is open in front. So the main, asked about somewhere nearby, has
 * this to go on and nothing better.
 *
 * One fix, held in memory, and no history. A restart forgets it, and the app
 * sends the next one within minutes; a file of where somebody has been is not
 * something this feature needs to keep. Turning sharing off forgets it too, so
 * "off" also means nothing is left to read.
 *
 * Nothing here logs a coordinate, and nothing sends one anywhere.
 */

/** Past this, a fix is reported as stale: the app has been closed or put away,
 *  and the person has had time to be somewhere else. */
export const LOCATION_STALE_MS = 30 * 60 * 1000;

/** How far ahead of this machine's clock a phone's timestamp may be before it
 *  is taken as wrong rather than as clock skew. */
const FUTURE_TOLERANCE_MS = 60 * 1000;

export interface PhoneFix {
  latitude: number;
  longitude: number;
  /** Horizontal accuracy in meters, when the phone gave one. */
  accuracy?: number;
  /** When the phone took the fix (Unix ms), when it said. */
  capturedAt?: number;
}

export interface StoredFix {
  latitude: number;
  longitude: number;
  accuracy?: number;
  capturedAt: number;
  receivedAt: number;
}

export interface LocationView extends StoredFix {
  ageSeconds: number;
  stale: boolean;
}

export class PhoneLocationStore {
  private fix: StoredFix | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Keep a fix, unless the one held is newer.
   *
   * The app re-sends after a dropped connection, so an older fix can arrive
   * after a newer one. A phone's own timestamp dates the fix; one missing, or
   * far in the future, is dated by its arrival.
   */
  record(fix: PhoneFix): StoredFix {
    const receivedAt = this.now();
    const captured = fix.capturedAt;
    const capturedAt =
      captured !== undefined && captured <= receivedAt + FUTURE_TOLERANCE_MS
        ? Math.min(captured, receivedAt)
        : receivedAt;
    if (this.fix && this.fix.capturedAt > capturedAt) return this.fix;
    this.fix = {
      latitude: fix.latitude,
      longitude: fix.longitude,
      ...(fix.accuracy !== undefined ? { accuracy: fix.accuracy } : {}),
      capturedAt,
      receivedAt,
    };
    return this.fix;
  }

  latest(): LocationView | null {
    if (!this.fix) return null;
    const age = Math.max(0, this.now() - this.fix.capturedAt);
    return { ...this.fix, ageSeconds: Math.floor(age / 1000), stale: age > LOCATION_STALE_MS };
  }

  clear(): void {
    this.fix = null;
  }
}

export const phoneLocation = new PhoneLocationStore();
