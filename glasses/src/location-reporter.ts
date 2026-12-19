// The phone's position, sent to the server for the main to read.
//
// A one-shot fix on a clock rather than the host's continuous updates: the
// server keeps only the latest fix and dates it, so a person sitting still in
// a cafe needs a fresh one every few minutes as much as one walking does, and
// continuous updates filtered by distance would leave that fix to age into
// "stale". Android also stops continuous updates whenever the WebView is
// suspended, so they would need re-arming on every resume anyway.
//
// Runs only while sharing is switched on and the app is in front. No fix
// (`null`: no signal in time, permission refused) sends nothing; the next tick
// tries again. Coordinates never go into a log line.

export interface PhoneFix {
  latitude: number
  longitude: number
  accuracy?: number
  capturedAt?: number
}

/** Two minutes: a walking person moves about 150 m in that time, which is
 *  still "nearby", for one GPS fix every two minutes of the phone's battery. */
export const LOCATION_INTERVAL_MS = 2 * 60_000

/** The host's menu backgrounds and foregrounds the app within a second;
 *  coming back that quickly is not a reason for another fix. */
const MIN_GAP_MS = 30_000

export interface LocationReporterDeps {
  /** The host's answer as it came, read through `usableFix`. */
  getFix(): Promise<unknown>
  send(fix: PhoneFix): Promise<void>
  log?(message: string): void
  intervalMs?: number
  now?(): number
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
  private foreground = true
  private stopped = false
  private timer: ReturnType<typeof setInterval> | null = null
  private inFlight = false
  private lastAttemptAt = -Infinity
  /** The log says when the outcome changes, not every two minutes. */
  private lastOutcome = ''
  private readonly intervalMs: number
  private readonly now: () => number
  private readonly deps: LocationReporterDeps

  constructor(deps: LocationReporterDeps) {
    this.deps = deps
    this.intervalMs = deps.intervalMs ?? LOCATION_INTERVAL_MS
    this.now = deps.now ?? Date.now
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return
    this.enabled = on
    this.lastOutcome = ''
    this.deps.log?.(`location: sharing ${on ? 'on' : 'off'}`)
    this.update()
  }

  setForeground(fg: boolean): void {
    if (fg === this.foreground) return
    this.foreground = fg
    this.update()
  }

  stop(): void {
    this.stopped = true
    this.update()
  }

  isRunning(): boolean {
    return this.timer !== null
  }

  private update(): void {
    const active = this.enabled && this.foreground && !this.stopped
    if (!active) {
      if (this.timer) {
        clearInterval(this.timer)
        this.timer = null
      }
      return
    }
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), this.intervalMs)
    if (this.now() - this.lastAttemptAt >= MIN_GAP_MS) void this.tick()
  }

  /** One fix, sent if there is one. Exposed for tests. */
  async tick(): Promise<void> {
    if (this.inFlight || this.stopped || !this.enabled || !this.foreground) return
    this.inFlight = true
    this.lastAttemptAt = this.now()
    try {
      let fix: PhoneFix | null
      try {
        fix = usableFix(await this.deps.getFix())
      } catch (err) {
        this.outcome(`location: no fix (${err instanceof Error ? err.message : 'failed'})`)
        return
      }
      if (!fix) {
        this.outcome('location: no fix')
        return
      }
      // Sharing may have been switched off while the fix was being taken.
      if (this.stopped || !this.enabled) return
      try {
        await this.deps.send(fix)
        this.outcome('location: sent')
      } catch (err) {
        this.outcome(`location: not sent (${err instanceof Error ? err.message : 'failed'})`)
      }
    } finally {
      this.inFlight = false
    }
  }

  private outcome(message: string): void {
    if (message === this.lastOutcome) return
    this.lastOutcome = message
    this.deps.log?.(message)
  }
}
