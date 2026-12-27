// Closing the app after a while without a gesture. The glasses drain while an
// app is open whatever the panel shows, so this is the setting that saves them.

import { describe, expect, test } from 'bun:test'
import { exitIdleMsFrom, GlassesController } from '../controller.ts'
import type { GlassesPlatform } from '../controller.ts'
import type { GlassesRelayItem } from '../types.ts'

const IDLE_MS = 5 * 60_000

type Internals = {
  lastGestureAt: number
  lastActivityAt: number
  openedAt: number
  exitIdleMs: number
  tickIdleExit(): void
  onRelayUpsert(item: GlassesRelayItem): void
}
const inner = (c: GlassesController) => c as unknown as Internals

function controller(mode: GlassesController['state']['mode'] = 'conversation') {
  const log: string[] = []
  const c = new GlassesController({
    onDevice: false,
    render() {},
    requestExit: () => log.push('dialogue'),
    exitNow: (reason: string) => log.push(`exit: ${reason}`),
    onForegroundRegained() {},
    saveState: () => log.push('saved'),
    loadState: async () => null,
    startMicCapture: async () => true,
    stopMicCapture: async () => {},
    transcribeAudio: async () => '',
  } as unknown as GlassesPlatform)
  c.state.sessions = [{ id: 's1', name: 'one', state: 'idle' }] as GlassesController['state']['sessions']
  c.state.mode = mode
  // The reconnect wants a `location`, which a test has none of.
  c.ws.connect = () => {}
  inner(c).exitIdleMs = IDLE_MS
  const old = Date.now() - IDLE_MS - 1
  inner(c).lastGestureAt = old
  inner(c).lastActivityAt = old
  inner(c).openedAt = old
  return { c, log }
}

describe('closing when nobody uses the app', () => {
  test('closes without asking, after saving the place', () => {
    for (const mode of ['session_list', 'conversation', 'overlay'] as const) {
      const { c, log } = controller(mode)
      inner(c).tickIdleExit()
      expect(log).toEqual(['saved', 'exit: idle'])
      expect(c.isStopped()).toBe(true)
    }
  })

  test('closes only once', () => {
    const { c, log } = controller()
    inner(c).tickIdleExit()
    inner(c).tickIdleExit()
    expect(log.filter((l) => l === 'exit: idle')).toHaveLength(1)
  })

  test('a dark panel and the background are counted as well', () => {
    const dark = controller()
    dark.c.state.screenOff = true
    inner(dark.c).tickIdleExit()
    expect(dark.c.isStopped()).toBe(true)

    const back = controller()
    back.c.onForegroundExit()
    inner(back.c).tickIdleExit()
    expect(back.c.isStopped()).toBe(true)
  })

  test('off unless switched on', () => {
    const { c } = controller()
    inner(c).exitIdleMs = 0
    inner(c).tickIdleExit()
    expect(c.isStopped()).toBe(false)
  })
})

describe('what keeps it open', () => {
  test('a gesture', () => {
    const { c } = controller()
    c.swipeDown()
    inner(c).tickIdleExit()
    expect(c.isStopped()).toBe(false)
  })

  test('being opened or brought back', () => {
    const { c } = controller()
    c.onForegroundEnter()
    inner(c).tickIdleExit()
    expect(c.isStopped()).toBe(false)
  })

  test('speaking and choosing an answer', () => {
    for (const mode of ['voice', 'choice'] as const) {
      const { c } = controller(mode)
      inner(c).tickIdleExit()
      expect(c.isStopped()).toBe(false)
    }
  })

  test('a question that has just taken a dark screen, but only for a moment', () => {
    const { c } = controller()
    c.state.screenOff = true
    inner(c).onRelayUpsert({
      id: 'i1',
      kind: 'waiting',
      source: 'auto',
      sessionId: 's1',
      text: 'Which migration?',
      present: 'takeover',
      createdAt: 1,
    } as GlassesRelayItem)
    inner(c).tickIdleExit()
    expect(c.isStopped()).toBe(false)

    inner(c).lastActivityAt = Date.now() - 31_000
    inner(c).tickIdleExit()
    expect(c.isStopped()).toBe(true)
  })

  test('the demo', () => {
    const { c } = controller('session_list')
    c.startDemo()
    inner(c).tickIdleExit()
    expect(c.isStopped()).toBe(false)
  })
})

test('a server without the field leaves it off', () => {
  expect(exitIdleMsFrom({})).toBeNull()
  expect(exitIdleMsFrom({ exitIdleSeconds: Number.NaN })).toBeNull()
  expect(exitIdleMsFrom({ exitIdleSeconds: 300 })).toBe(300_000)
})
