// The phone's position goes to the server only while sharing is on and the
// app is in front, and a missing fix sends nothing.

import { afterEach, describe, expect, test } from 'bun:test'
import { GlassesController } from '../controller.ts'
import type { GlassesPlatform } from '../controller.ts'
import { LocationReporter, usableFix } from '../location-reporter.ts'
import type { PhoneFix } from '../location-reporter.ts'

const reporters: LocationReporter[] = []
afterEach(() => {
  for (const r of reporters.splice(0)) r.stop()
})

function reporter(fixes: unknown[], opts: { failSend?: boolean } = {}) {
  const sent: PhoneFix[] = []
  const logs: string[] = []
  let now = 1_000_000
  const r = new LocationReporter({
    getFix: async () => (fixes.length ? fixes.shift() : null),
    send: async (fix) => {
      if (opts.failSend) throw new Error('location 409')
      sent.push(fix)
    },
    log: (m) => logs.push(m),
    // Long enough that the clock never fires inside a test; ticks are driven.
    intervalMs: 3_600_000,
    now: () => now,
  })
  reporters.push(r)
  return { r, sent, logs, advance: (ms: number) => (now += ms) }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('LocationReporter', () => {
  test('sends nothing while sharing is off', async () => {
    const { r, sent } = reporter([{ latitude: 1, longitude: 2 }])
    await r.tick()
    expect(sent).toEqual([])
    expect(r.isRunning()).toBe(false)
  })

  test('switching on takes a fix at once and keeps a clock', async () => {
    const { r, sent } = reporter([{ latitude: 35.6, longitude: 139.7, accuracy: 20, timestamp: 1700000000000 }])
    r.setEnabled(true)
    await flush()
    expect(sent).toEqual([{ latitude: 35.6, longitude: 139.7, accuracy: 20, capturedAt: 1700000000000 }])
    expect(r.isRunning()).toBe(true)
  })

  test('a null fix sends nothing, and the next tick tries again', async () => {
    const { r, sent } = reporter([null, { latitude: 1, longitude: 2 }])
    r.setEnabled(true)
    await flush()
    expect(sent).toEqual([])
    await r.tick()
    expect(sent).toEqual([{ latitude: 1, longitude: 2 }])
  })

  test('stops in the background and starts again in front', async () => {
    const { r, sent, advance } = reporter([{ latitude: 1, longitude: 1 }, { latitude: 2, longitude: 2 }])
    r.setEnabled(true)
    await flush()
    r.setForeground(false)
    expect(r.isRunning()).toBe(false)
    await r.tick()
    expect(sent).toHaveLength(1)
    advance(60_000)
    r.setForeground(true)
    await flush()
    expect(r.isRunning()).toBe(true)
    expect(sent).toHaveLength(2)
  })

  test('coming straight back from the host menu takes no extra fix', async () => {
    const { r, sent, advance } = reporter([{ latitude: 1, longitude: 1 }, { latitude: 2, longitude: 2 }])
    r.setEnabled(true)
    await flush()
    r.setForeground(false)
    advance(1_000)
    r.setForeground(true)
    await flush()
    expect(sent).toHaveLength(1)
  })

  test('switching off stops the clock', async () => {
    const { r } = reporter([{ latitude: 1, longitude: 1 }])
    r.setEnabled(true)
    await flush()
    r.setEnabled(false)
    expect(r.isRunning()).toBe(false)
  })

  test('a refused send is logged once, without the position', async () => {
    const { r, logs } = reporter(
      [{ latitude: 35.123456, longitude: 139.654321 }, { latitude: 35.123456, longitude: 139.654321 }],
      { failSend: true },
    )
    r.setEnabled(true)
    await flush()
    await r.tick()
    const failures = logs.filter((l) => l.startsWith('location: not sent'))
    expect(failures).toHaveLength(1)
    expect(logs.join('\n')).not.toContain('35.12')
    expect(logs.join('\n')).not.toContain('139.65')
  })

  test('stop is for good', async () => {
    const { r, sent } = reporter([{ latitude: 1, longitude: 1 }])
    r.stop()
    r.setEnabled(true)
    await flush()
    expect(sent).toEqual([])
    expect(r.isRunning()).toBe(false)
  })
})

describe('usableFix', () => {
  test('reads the host shape', () => {
    expect(usableFix({ latitude: 1, longitude: 2, accuracy: 3, timestamp: 4.4, speed: 9 })).toEqual({
      latitude: 1,
      longitude: 2,
      accuracy: 3,
      capturedAt: 4,
    })
  })

  test('refuses what is not a position', () => {
    expect(usableFix(null)).toBeNull()
    expect(usableFix({ latitude: Number.NaN, longitude: 1 })).toBeNull()
    expect(usableFix({ latitude: 100, longitude: 1 })).toBeNull()
    expect(usableFix({ latitude: '1', longitude: 1 })).toBeNull()
  })
})

describe('the controller', () => {
  const platform = (getLocation?: () => Promise<unknown>) =>
    ({
      onDevice: false,
      render() {},
      renderHeader() {},
      requestExit() {},
      async startMicCapture() { return true },
      async stopMicCapture() {},
      async transcribeAudio() { return '' },
      onForegroundRegained() {},
      ...(getLocation ? { getLocation } : {}),
    }) as unknown as GlassesPlatform

  type Inner = { location: LocationReporter | null }

  test('keeps no reporter where the platform cannot read a position', () => {
    const c = new GlassesController(platform())
    expect((c as unknown as Inner).location).toBeNull()
  })

  test('the reporter follows the app to the background and stops with it', async () => {
    const c = new GlassesController(platform(async () => null))
    // No server here: the resume's reconnect is not what is under test.
    ;(c.ws as unknown as { connect(): void }).connect = () => {}
    const r = (c as unknown as Inner).location as LocationReporter
    r.setEnabled(true)
    expect(r.isRunning()).toBe(true)
    c.onForegroundExit()
    expect(r.isRunning()).toBe(false)
    c.onForegroundEnter()
    expect(r.isRunning()).toBe(true)
    c.onHostExit('system')
    expect(r.isRunning()).toBe(false)
  })
})
