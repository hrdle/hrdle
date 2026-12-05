import { describe, expect, test } from 'bun:test'
import layoutJson from '../../widget/layout.json'
import manifestJson from '../../widget/manifest.template.json'
import { bindData, readPath, renderView, type WidgetLayout, type WidgetManifest } from '../widget-render.ts'

const layout = layoutJson as unknown as WidgetLayout
const manifest = manifestJson as unknown as WidgetManifest

describe('bindData', () => {
  test('a response reaches the container its binding names', () => {
    const bound = bindData(manifest, { card: 'hello', usage: 'u' })
    expect(bound.card).toBe('hello')
    expect(bound.usage).toBe('u')
  })

  test('a path that does not resolve renders empty', () => {
    expect(bindData(manifest, {}).card).toBe('')
    expect(readPath({ a: { b: 1 } }, '$.a.b')).toBe(1)
    expect(readPath({ a: 1 }, '$.a.b')).toBeUndefined()
  })
})

describe('renderView', () => {
  test('lines past the container height are counted as clipped, not drawn', () => {
    const text = Array.from({ length: 14 }, (_, i) => `line ${i}`).join('\n')
    const [card] = renderView(layout, 'card', { card: text })
    expect(card.lines).toHaveLength(10)
    expect(card.clipped).toBe(4)
  })

  test('long text wraps at the container width', () => {
    const [card] = renderView(layout, 'card', { card: 'あ'.repeat(60) })
    expect(card.lines.length).toBeGreaterThan(1)
    expect(card.clipped).toBe(0)
  })

  test('size is counted in UTF-8 bytes', () => {
    const [card] = renderView(layout, 'card', { card: 'あ' })
    expect(card.bytes).toBe(3)
  })
})
