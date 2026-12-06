import { afterEach, describe, expect, test } from 'bun:test'
import { fromOldServer, isOldServer, withOldKeys } from '../old-server.ts'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function serveVersion(version: string | null) {
  let asked = 0
  globalThis.fetch = (async () => {
    asked++
    return version === null ? new Response('no', { status: 500 }) : Response.json({ status: 'ok', version })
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

  test('0.3.x is old, 0.4.0 and later are not', async () => {
    serveVersion('0.3.286')
    expect(await isOldServer('https://a')).toBe(true)
    serveVersion('0.4.0')
    expect(await isOldServer('https://b')).toBe(false)
    serveVersion('1.0.0')
    expect(await isOldServer('https://c')).toBe(false)
  })

  test('an unreadable answer counts as new, and one address is asked once', async () => {
    const asked = serveVersion(null)
    expect(await isOldServer('https://d')).toBe(false)
    expect(await isOldServer('https://d')).toBe(false)
    expect(asked()).toBe(1)
  })
})
