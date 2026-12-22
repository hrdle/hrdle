// The phone's position goes to the server only when the server asks, only
// while sharing is on, and a missing fix sends nothing.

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
  let taken = 0
  const r = new LocationReporter({
    getFix: async () => {
      taken++
      return fixes.length ? fixes.shift() : null
    },
    send: async (fix) => {
      if (opts.failSend) throw new Error('location 409')
      sent.push(fix)
    },
    log: (m) => logs.push(m),
  })
  reporters.push(r)
  return { r, sent, logs, taken: () => taken }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('LocationReporter', () => {
  test('takes nothing until asked', async () => {
    const { r, taken } = reporter([{ latitude: 1, longitude: 2 }])
    r.setEnabled(true)
    await flush()
    expect(taken()).toBe(0)
  })

  test('sends nothing while sharing is off, and does not even take a fix', async () => {
    const { r, sent, taken } = reporter([{ latitude: 1, longitude: 2 }])
    await r.request()
    expect(sent).toEqual([])
    expect(taken()).toBe(0)
  })

  test('a request takes one fix and sends it', async () => {
    const { r, sent } = reporter([{ latitude: 35.6, longitude: 139.7, accuracy: 20, timestamp: 1700000000000 }])
    r.setEnabled(true)
    await r.request()
    expect(sent).toEqual([{ latitude: 35.6, longitude: 139.7, accuracy: 20, capturedAt: 1700000000000 }])
  })

  test('a null fix sends nothing, and the next request tries again', async () => {
    const { r, sent } = reporter([null, { latitude: 1, longitude: 2 }])
    r.setEnabled(true)
    await r.request()
    expect(sent).toEqual([])
    await r.request()
    expect(sent).toEqual([{ latitude: 1, longitude: 2 }])
  })

  test('a request while a fix is being taken is answered by that one', async () => {
    const { r, sent, taken } = reporter([{ latitude: 1, longitude: 1 }, { latitude: 2, longitude: 2 }])
    r.setEnabled(true)
    await Promise.all([r.request(), r.request()])
    expect(taken()).toBe(1)
    expect(sent).toHaveLength(1)
  })

  test('switched off while the fix is taken, sends nothing', async () => {
    const { r, sent } = reporter([{ latitude: 1, longitude: 1 }])
    r.setEnabled(true)
    const pending = r.request()
    r.setEnabled(false)
    await pending
    expect(sent).toEqual([])
  })

  test('a refused send is logged without the position', async () => {
    const { r, logs } = reporter([{ latitude: 35.123456, longitude: 139.654321 }], { failSend: true })
    r.setEnabled(true)
    await r.request()
    expect(logs.some((l) => l.startsWith('location: not sent'))).toBe(true)
    expect(logs.join('\n')).not.toContain('35.12')
    expect(logs.join('\n')).not.toContain('139.65')
  })

  test('stop is for good', async () => {
    const { r, sent } = reporter([{ latitude: 1, longitude: 1 }])
    r.stop()
    r.setEnabled(true)
    await r.request()
    expect(sent).toEqual([])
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

  test('a location request over the socket reaches the reporter', async () => {
    let taken = 0
    const c = new GlassesController(platform(async () => {
      taken++
      return null
    }))
    const r = (c as unknown as Inner).location as LocationReporter
    r.setEnabled(true)
    const callbacks = (c.ws as unknown as { callbacks: { onLocationRequest?: () => void } }).callbacks
    callbacks.onLocationRequest?.()
    await flush()
    expect(taken).toBe(1)
    c.onHostExit('system')
    callbacks.onLocationRequest?.()
    await flush()
    expect(taken).toBe(1)
  })
})
