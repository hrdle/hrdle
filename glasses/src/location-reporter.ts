// The phone's position, sent to the server when the server asks for it.
//
// Only on request (`location-request` over the socket), never on a clock: the
// main asks when a question depends on where the person is, and the phone's
// location services stay off the rest of the time.
//
// Answers only while sharing is switched on, which the server also checks.
// No fix (`null`: no signal in time, permission refused) sends nothing, and
// the server's wait runs out. Coordinates never go into a log line.

export interface PhoneFix {
  latitude: number
  longitude: number
  accuracy?: number
  capturedAt?: number
}

export interface LocationReporterDeps {
  /** The host's answer as it came, read through `usableFix`. */
  getFix(): Promise<unknown>
  send(fix: PhoneFix): Promise<void>
  log?(message: string): void
}

/** A fix worth sending, or null. The host's `null` covers most failures; this
 *  covers a host that hands back something that is not a position. */
export function usableFix(raw: unknown): PhoneFix | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const lat = r.latitude
  const lon = r.longitude
  if (typeof lat !== 'number' || typeof lon !== 'number') return null
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  const fix: PhoneFix = { latitude: lat, longitude: lon }
  if (typeof r.accuracy === 'number' && Number.isFinite(r.accuracy) && r.accuracy >= 0) fix.accuracy = r.accuracy
  if (typeof r.timestamp === 'number' && Number.isFinite(r.timestamp) && r.timestamp > 0) {
    fix.capturedAt = Math.round(r.timestamp)
  }
  return fix
}

export class LocationReporter {
  private enabled = false
  private stopped = false
  private inFlight = false
  private readonly deps: LocationReporterDeps

  constructor(deps: LocationReporterDeps) {
    this.deps = deps
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return
    this.enabled = on
    this.deps.log?.(`location: sharing ${on ? 'on' : 'off'}`)
  }

  stop(): void {
    this.stopped = true
  }

  /** The server asked: one fix, sent if there is one. A request that comes
   *  while one is being taken is answered by that one. */
  async request(): Promise<void> {
    if (this.inFlight || this.stopped || !this.enabled) return
    this.inFlight = true
    try {
      let fix: PhoneFix | null
      try {
        fix = usableFix(await this.deps.getFix())
      } catch (err) {
        this.deps.log?.(`location: no fix (${err instanceof Error ? err.message : 'failed'})`)
        return
      }
      if (!fix) {
        this.deps.log?.('location: no fix')
        return
      }
      // Sharing may have been switched off while the fix was being taken.
      if (this.stopped || !this.enabled) return
      try {
        await this.deps.send(fix)
        this.deps.log?.('location: sent')
      } catch (err) {
        this.deps.log?.(`location: not sent (${err instanceof Error ? err.message : 'failed'})`)
      }
    } finally {
      this.inFlight = false
    }
  }
}
