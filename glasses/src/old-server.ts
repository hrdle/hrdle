/**
 * Speaking to a server older than 0.4.0, which still names a block a pane and
 * a window a tab, and serves conversations and input under other paths.
 *
 * Migration code: delete this file and its callers a month after 0.4.0 is
 * released, in the next ehpk.
 */

const NEW_NAME: Record<string, string> = {
  paneId: 'blockId',
  panes: 'blocks',
  tabId: 'windowId',
  tabs: 'windows',
  activeTabId: 'activeWindowId',
  paneCount: 'blockCount',
}

/** What an older server sent, under the names this app reads. A newer
 *  server's data carries none of the old names and comes back as it was. */
export function fromOldServer<T>(value: T): T {
  if (Array.isArray(value)) return value.map(fromOldServer) as T
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) out[NEW_NAME[k] ?? k] = fromOldServer(v)
  return out as T
}

/** A message both servers read: each drops the key it does not know. */
export function withOldKeys<T extends Record<string, unknown>>(msg: T): T {
  const out: Record<string, unknown> = { ...msg }
  if (typeof msg.blockId === 'string') out.paneId = msg.blockId
  if (typeof msg.windowId === 'string') out.tabId = msg.windowId
  return out as T
}

let checked: { base: string; old: Promise<boolean> } | null = null

/** Whether the server at `base` still speaks of panes and tabs, asked once
 *  per address. Its `/health` carries no `api` generation; an answer that
 *  cannot be read counts as new, because the new paths are the ones that stay,
 *  but it is not kept: the phone waking with the tailnet still down would
 *  otherwise fix the answer for the life of the app. */
export function isOldServer(base: string): Promise<boolean> {
  if (checked?.base !== base) {
    const entry: { base: string; old: Promise<boolean> } = { base, old: Promise.resolve(false) }
    entry.old = fetch(`${base}/health`)
      .then((res) => {
        if (!res.ok) throw new Error(`health ${res.status}`)
        return res.json() as Promise<{ status?: string; api?: number }>
      })
      .then((h) => h.status === 'ok' && h.api === undefined)
      .catch(() => {
        if (checked === entry) checked = null
        return false
      })
    checked = entry
  }
  return checked.old
}
