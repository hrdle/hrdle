import { afterEach, describe, expect, test } from 'bun:test'
import { fromOldServer, isOldServer, withOldKeys } from '../old-server.ts'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function serveHealth(health: Record<string, unknown> | null) {
  let asked = 0
  globalThis.fetch = (async () => {
    asked++
    return health === null ? new Response('no', { status: 500 }) : Response.json(health)
  }) as unknown as typeof fetch
  return () => asked
}

describe('an older server', () => {
  test('its session list is read under the new names', () => {
    const old = { sessions: [{ id: 'w1', panes: [{ paneId: '%1', tabId: 't1' }], tabs: [{ id: 't1', paneCount: 1 }], activeTabId: 't1' }] }
    expect(fromOldServer(old) as unknown).toEqual({
      sessions: [{ id: 'w1', blocks: [{ blockId: '%1', windowId: 't1' }], windows: [{ id: 't1', blockCount: 1 }], activeWindowId: 't1' }],
    })
  })

  test('a newer server\'s data comes back as it was', () => {
    const now = { type: 'viewport', blockId: 'b', viewport: { lines: ['a', 'b'], cursor: { x: 1 } } }
    expect(fromOldServer(now)).toEqual(now)
  })

  test('a message carries both names, so either server reads it', () => {
    expect(withOldKeys({ type: "input", blockId: "b", windowId: "w", data: "x" }) as unknown).toEqual({
      type: 'input', blockId: 'b', paneId: 'b', windowId: 'w', tabId: 'w', data: 'x',
    })
  })

  test('a server with no api generation is old, whatever its version says', async () => {
    serveHealth({ status: 'ok', version: '0.3.286' })
    expect(await isOldServer('https://a')).toBe(true)
    serveHealth({ status: 'ok', version: '0.3.291', api: 2 })
    expect(await isOldServer('https://b')).toBe(false)
  })

  test('a readable answer is asked for once per address', async () => {
    const asked = serveHealth({ status: 'ok', version: '0.3.286' })
    expect(await isOldServer('https://c')).toBe(true)
    expect(await isOldServer('https://c')).toBe(true)
    expect(asked()).toBe(1)
  })

  test('an unreadable answer counts as new but is asked again, so a server back from a blip is read', async () => {
    const failed = serveHealth(null)
    expect(await isOldServer('https://d')).toBe(false)
    expect(failed()).toBe(1)
    serveHealth({ status: 'ok', version: '0.3.286' })
    expect(await isOldServer('https://d')).toBe(true)
  })
})
