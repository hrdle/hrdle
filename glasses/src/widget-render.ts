// What the dashboard widget would show, worked out the way the Even app is
// documented to: the response goes through `data.responseMap`, then each
// container takes the string its `bindings` entry names, laid out top-left at
// size 20 with a 28px line, wrapped and clipped to the container.
//
// The app and firmware draw the real thing and nothing here is theirs, so
// this is a reading of their documented rules rather than a copy of their
// renderer. Wrapping uses the panel's own advances (`splitLines`), which are
// measured for the plugin's text containers; the widget's size-20 font is
// assumed to advance the same.

import { splitLines } from './metrics.ts'

export const WIDGET_LINE_H = 28
/** Refreshed text is capped at this many UTF-8 bytes per container. */
export const WIDGET_MAX_BYTES = 512
export const VIEW_SIZE = { card: { w: 352, h: 288 }, expanded: { w: 576, h: 288 } } as const
export type ViewName = keyof typeof VIEW_SIZE

export interface WidgetContainer {
  containerID: number
  containerName: string
  xPosition: number
  yPosition: number
  width: number
  height: number
  content: string
}

export interface WidgetLayout {
  card: { textObject: WidgetContainer[] }
  expanded: { textObject: WidgetContainer[] }
}

export interface WidgetManifest {
  data: { responseMap: Record<string, string> }
  bindings: Record<string, { from: string }>
}

export interface RenderedContainer {
  container: WidgetContainer
  /** The lines that fit, as they would be drawn. */
  lines: string[]
  /** Lines wrapped past the container's height and so never seen. */
  clipped: number
  bytes: number
}

/** `$.a.b` against a JSON value; anything that does not resolve is empty. */
export function readPath(value: unknown, path: string): unknown {
  if (!path.startsWith('$')) return undefined
  let at: unknown = value
  for (const key of path.slice(1).split('.').filter(Boolean)) {
    if (at === null || typeof at !== 'object') return undefined
    at = (at as Record<string, unknown>)[key]
  }
  return at
}

export function bindData(
  manifest: WidgetManifest,
  response: unknown,
  config: Record<string, unknown> = {},
): Record<string, string> {
  const data: Record<string, unknown> = {}
  for (const [field, path] of Object.entries(manifest.data.responseMap)) data[field] = readPath(response, path)
  const out: Record<string, string> = {}
  for (const [name, { from }] of Object.entries(manifest.bindings)) {
    const [scope, field] = from.split('.', 2)
    const value = scope === 'data' ? data[field] : scope === 'config' ? config[field] : undefined
    out[name] = value === undefined || value === null ? '' : String(value)
  }
  return out
}

export function renderView(
  layout: WidgetLayout,
  view: ViewName,
  bound: Record<string, string>,
): RenderedContainer[] {
  return layout[view].textObject.map((container) => {
    const text = bound[container.containerName] ?? container.content
    const all = text ? splitLines(text, container.width) : []
    const fits = Math.floor(container.height / WIDGET_LINE_H)
    return {
      container,
      lines: all.slice(0, fits),
      clipped: Math.max(0, all.length - fits),
      bytes: new TextEncoder().encode(text).length,
    }
  })
}
