// The dashboard widget emulator - its own page (`?widget`).
//
// The official simulator cannot show a widget, and the real one is only seen
// after an upload and a phone, so every change to how the card shares its
// lines would otherwise cost a Beta. This draws both views from the layout and
// manifest the build packs, filled from the sample in the manifest or from the
// server's live endpoint, through the same painter as the simulator.
//
// What it cannot promise is the firmware's own wrapping: see widget-render.ts.

import layoutJson from '../widget/layout.json'
import manifestJson from '../widget/manifest.template.json'
import { getWidget, setBaseUrl } from './api.ts'
import { BASELINE, createPanelPainter } from './panel-paint.ts'
import { readStoredSync } from './storage.ts'
import {
  bindData,
  renderView,
  VIEW_SIZE,
  type RenderedContainer,
  type ViewName,
  WIDGET_LINE_H,
  WIDGET_MAX_BYTES,
  type WidgetLayout,
  type WidgetManifest,
} from './widget-render.ts'

const layout = layoutJson as unknown as WidgetLayout
const manifest = manifestJson as unknown as WidgetManifest & {
  defaultData: { response: unknown }
}

/** The Even app refreshes no faster than this. */
const REFRESH_MS = 60_000

const STYLE = `
  :root { color-scheme: dark; }
  * { margin: 0; box-sizing: border-box; }
  body { background: #0b0f0a; color: #d8ded6;
         font: 14px/1.6 -apple-system, "Segoe UI", "Hiragino Sans", sans-serif; }
  .wrap { width: min(1000px, 100%); margin: 0 auto; padding: 18px 16px 32px;
          display: flex; flex-direction: column; gap: 14px; }
  header { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
  h1 { font-size: 16px; font-weight: 700; color: #9fb39a; }
  a { color: #7cc98f; }
  .controls { margin-left: auto; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  select, button { font: inherit; font-size: 13px; padding: 7px 10px; border-radius: 6px;
                   border: 1px solid #33402f; background: #1d251c; color: #d8ded6; cursor: pointer; }
  label.check { display: flex; gap: 6px; align-items: center; font-size: 13px; }
  .views { display: flex; gap: 16px; flex-wrap: wrap; align-items: flex-start; }
  figure { display: flex; flex-direction: column; gap: 6px; }
  figcaption { font-size: 11px; letter-spacing: .1em; text-transform: uppercase;
               color: #7d867a; font-weight: 700; }
  .lens { position: relative; border-radius: 10px; overflow: hidden;
          background: #101410 center/cover no-repeat; box-shadow: 0 8px 40px rgba(0,0,0,.5); }
  .lens::after { content: ''; position: absolute; inset: 0;
                 background: linear-gradient(180deg, rgba(4,8,6,.22), rgba(4,8,6,.30)); }
  .lens canvas { position: relative; display: block; z-index: 1; }
  .status { font-size: 12px; color: #6b736a; min-height: 1.6em; }
  table { border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 3px 10px 3px 0; border-bottom: 1px solid #1f281d; }
  th { color: #7d867a; font-weight: 600; }
  .warn { color: #e8b35a; }
  textarea { font: 12px/1.5 ui-monospace, Menlo, monospace; color: #9fb39a; background: #0f140e;
             padding: 10px; border-radius: 6px; border: 1px solid #33402f; width: 100%; }
`

export function startWidgetUI(): void {
  const params = new URLSearchParams(location.search)
  const hubUrl = params.get('hub')
  if (hubUrl) setBaseUrl(hubUrl)

  document.title = `${__PRODUCT_NAME__} - widget`
  const style = document.createElement('style')
  style.textContent = STYLE
  document.head.appendChild(style)

  // The simulator's backdrop, so a widget is judged against a room rather than
  // black: the G2 is see-through.
  const bgUrl = params.get('bg') ?? readStoredSync('glasses-bg') ?? `${import.meta.env.BASE_URL}scene-meeting.jpg`
  const simHref = hubUrl ? `./?hub=${encodeURIComponent(hubUrl)}` : './'

  const app = document.querySelector<HTMLDivElement>('#app')
  if (!app) return
  app.innerHTML = `
    <div class="wrap">
      <header>
        <h1>${__PRODUCT_NAME__} widget</h1>
        <a href="${simHref}">simulator</a>
        <div class="controls">
          <select id="source">
            <option value="live">live data</option>
            <option value="sample">manifest sample / edited</option>
          </select>
          <select id="lang">
            <option value="ja">ja</option>
            <option value="en">en</option>
          </select>
          <label class="check"><input type="checkbox" id="outline" checked> outlines</label>
          <button type="button" id="reload">Reload</button>
        </div>
      </header>
      <div class="views">
        <figure><figcaption>Card 352x288</figcaption>
          <div class="lens"><canvas id="card" width="${VIEW_SIZE.card.w}" height="${VIEW_SIZE.card.h}"></canvas></div></figure>
        <figure><figcaption>Expanded 576x288</figcaption>
          <div class="lens"><canvas id="expanded" width="${VIEW_SIZE.expanded.w}" height="${VIEW_SIZE.expanded.h}"></canvas></div></figure>
      </div>
      <div class="status" id="status"></div>
      <table id="report"></table>
      <textarea id="raw" spellcheck="false" rows="14"></textarea>
    </div>`

  for (const lens of app.querySelectorAll<HTMLDivElement>('.lens')) lens.style.backgroundImage = `url("${bgUrl}")`

  const $ = <T extends HTMLElement>(id: string) => app.querySelector<T>(`#${id}`) as T
  const source = $<HTMLSelectElement>('source')
  const lang = $<HTMLSelectElement>('lang')
  const outline = $<HTMLInputElement>('outline')
  const status = $<HTMLDivElement>('status')
  const report = $<HTMLTableElement>('report')
  const raw = $<HTMLTextAreaElement>('raw')
  lang.value = params.get('lang') ?? 'ja'
  if (params.get('source') === 'sample') source.value = 'sample'

  const painters = {
    card: createPanelPainter($<HTMLCanvasElement>('card')),
    expanded: createPanelPainter($<HTMLCanvasElement>('expanded')),
  }

  let response: unknown = manifest.defaultData.response

  function draw(): void {
    const bound = bindData(manifest, response)
    const rows: string[] = []
    for (const view of ['card', 'expanded'] as ViewName[]) {
      const rendered = renderView(layout, view, bound)
      paint(view, rendered)
      for (const r of rendered) {
        const over = r.bytes > WIDGET_MAX_BYTES
        rows.push(
          `<tr><td>${view}</td><td>${r.container.containerName}</td>` +
            `<td>${r.lines.length}/${Math.floor(r.container.height / WIDGET_LINE_H)} lines</td>` +
            `<td class="${r.clipped ? 'warn' : ''}">${r.clipped ? `${r.clipped} clipped` : ''}</td>` +
            `<td class="${over ? 'warn' : ''}">${r.bytes} bytes${over ? ' (over 512)' : ''}</td></tr>`,
        )
      }
    }
    report.innerHTML = `<tr><th>view</th><th>container</th><th>shown</th><th></th><th>size</th></tr>${rows.join('')}`
    if (document.activeElement !== raw) raw.value = JSON.stringify(response, null, 2)
  }

  function paint(view: ViewName, rendered: RenderedContainer[]): void {
    const painter = painters[view]
    const ctx = painter.beginFrame()
    if (!ctx) return
    for (const { container, lines } of rendered) {
      lines.forEach((line, i) => {
        painter.drawRow(ctx, line, container.xPosition, container.yPosition + BASELINE + i * WIDGET_LINE_H)
      })
      if (outline.checked) {
        ctx.save()
        ctx.shadowBlur = 0
        ctx.strokeStyle = 'rgba(232, 179, 90, 0.6)'
        ctx.setLineDash([4, 3])
        ctx.strokeRect(container.xPosition + 0.5, container.yPosition + 0.5, container.width - 1, container.height - 1)
        ctx.restore()
      }
    }
    painter.endFrame(ctx)
  }

  async function load(): Promise<void> {
    if (source.value === 'sample') {
      response = manifest.defaultData.response
      status.textContent = 'manifest sample'
    } else {
      try {
        response = await getWidget(lang.value)
        status.textContent = `live, ${new Date().toLocaleTimeString()} (refreshes every 60s)`
      } catch (err) {
        status.textContent = `could not fetch the widget data: ${err}`
      }
    }
    draw()
  }

  // Editing the JSON redraws at once: trying how a card shares its lines is
  // the job, and it should not wait for the server to say something long.
  raw.addEventListener('input', () => {
    try {
      response = JSON.parse(raw.value)
      source.value = 'sample'
      status.textContent = 'edited by hand'
      draw()
    } catch {
      status.textContent = 'not valid JSON yet'
    }
  })

  source.addEventListener('change', load)
  lang.addEventListener('change', load)
  outline.addEventListener('change', draw)
  $<HTMLButtonElement>('reload').addEventListener('click', load)
  setInterval(() => {
    if (source.value === 'live') void load()
  }, REFRESH_MS)
  void load()
}
