import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { FLAG_CURSOR_VISIBLE, FLAG_KEYFRAME, MSG_FRAME, SEG_NARROW, Writer } from '../../../../shared/cellwire';
import { coverFit } from '../../../../shared/pane-cover';
import type { PaneCover } from '../../../../shared/types';
import { actionTestId } from '../../../src/actions/sessionActions';
import { bootApp, openChatView, showConversation } from './fixtures';

/**
 * The fast (cell) renderer behind the same panes as xterm.js: it opens, draws,
 * and gives way to the keyboard at the same places, and one that fails goes
 * back to xterm.js instead of taking the page with it.
 */

type Renderer = 'cells' | 'xterm';
type Box = { x: number; y: number; width: number; height: number };

const SPOTS = ['bottom-left', 'bottom-center', 'bottom-right', 'top-left', 'top-center', 'top-right'];
const PANES = ['%1', '%2'];

const SESSION = {
  id: 'demo',
  name: 'demo',
  instanceId: 'demo-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastAccessedAt: '2026-01-01T00:00:00.000Z',
  state: 'idle',
  currentPath: '/home/dev/project',
  theme: 'default',
  blocks: PANES.map((blockId, i) => ({ blockId, isActive: i === 0, currentCommand: 'zsh', currentPath: '/home/dev/project' })),
};

/** A whole screen of `cols` x `rows`, every row the same text, as the server sends a keyframe. */
function keyframe(slot: number, cols: number, rows: number, seq: number): Buffer {
  const w = new Writer();
  w.u16(slot);
  w.u8(MSG_FRAME);
  w.u8(FLAG_KEYFRAME | FLAG_CURSOR_VISIBLE);
  w.u32(seq);
  w.u16(cols);
  w.u16(rows);
  w.u16(0);
  w.u16(0);
  w.u32(0);
  w.u32(0);
  w.varint(0);
  w.varint(0);
  w.varint(rows);
  const text = Buffer.from(`pane ${slot} `.repeat(cols).slice(0, cols));
  for (let row = 0; row < rows; row++) {
    w.varint(row);
    w.varint(0);
    w.varint(1);
    w.varint(SEG_NARROW);
    w.varint(text.length);
    w.append(text);
  }
  return Buffer.from(w.written());
}

/** Answers as the server does, the panes split at `split` and drawn in cells when they were asked for. */
async function serve(page: Page) {
  const server = { split: 0.5, layouts: 0, relayout: () => {} };
  await page.routeWebSocket('**/ws/**', (ws: WebSocketRoute) => {
    let cells = false;
    let seq = 0;
    let zoomed = false;
    let size = { cols: 157, rows: 39, cover: undefined as PaneCover | undefined };
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [SESSION] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    const layout = () => {
      server.layouts++;
      const { cols, rows, cover } = size;
      const left = Math.round((cols - 1) * server.split);
      const leaf = (blockId: number, x: number, width: number) => {
        const fit = coverFit({ x, y: 0, width, height: rows }, cols, rows, cover);
        return { type: 'leaf', x, y: 0, width, height: rows, blockId, ...(fit ? { fit } : {}) };
      };
      const children = zoomed ? [leaf(1, 0, cols)] : [leaf(1, 0, left), leaf(2, left + 1, cols - left - 1)];
      ws.send(
        JSON.stringify({
          type: 'layout',
          sessionId: 'demo',
          layout: zoomed ? children[0] : { type: 'horizontal', x: 0, y: 0, width: cols, height: rows, children },
          zoomedPaneId: zoomed ? '%1' : null,
          coverApplied: true,
        }),
      );
      for (const c of children) {
        const at = { cols: c.width, rows: c.height, ...('fit' in c ? c.fit : {}) } as { cols: number; rows: number };
        if (cells) ws.send(keyframe(c.blockId, at.cols, at.rows, ++seq));
      }
    };
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe' && msg.sessionId === 'demo') {
        cells = msg.cells === true;
        ws.send(JSON.stringify({ type: 'subscribed', sessionId: 'demo', ...(cells ? { cells: true } : {}) }));
        if (cells) for (const slot of [1, 2]) ws.send(JSON.stringify({ type: 'cells-slot', sessionId: 'demo', blockId: `%${slot}`, slot }));
        server.relayout = layout;
        layout();
      } else if (msg.type === 'resize') {
        size = { cols: msg.cols, rows: msg.rows, cover: msg.cover };
        layout();
      } else if (msg.type === 'zoom-block') {
        zoomed = true;
        layout();
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
      }
    });
  });
  return server;
}

/** Chooses the renderer, on a page that has the WebGL2 the fast one asks for unless it is taken away. */
async function choose(page: Page, renderer: Renderer, { gl = true } = {}) {
  await page.addInitScript(
    ({ renderer, gl }) => {
      localStorage.setItem('hrdle-language', 'en');
      if (!localStorage.getItem('hrdle-terminal-renderer')) localStorage.setItem('hrdle-terminal-renderer', renderer);
      localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
      // The app refuses a WebGL2 that runs in software, which is all a headless browser has.
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: object) {
        if (type === 'webgl2' && !gl) return null;
        return getContext.call(this, type, { ...options, failIfMajorPerformanceCaveat: false });
      } as typeof getContext;
    },
    { renderer, gl },
  );
}

async function open(page: Page, renderer: Renderer, options?: { gl?: boolean }) {
  await choose(page, renderer, options);
  const server = await serve(page);
  await bootApp(page, { sessions: [SESSION], ownsWebSocket: true });
  await page.goto('/?workspace=demo');
  return server;
}

const isPhone = (page: Page) => Math.min(...Object.values(page.viewportSize() ?? { width: 0 })) < 700;
const visiblePanes = (page: Page) => (isPhone(page) ? [PANES[0]] : PANES);
const screenOf = (page: Page, id: string) => page.locator(`[data-block-id="${id}"] .xterm-screen`);

async function screens(page: Page) {
  return Promise.all(visiblePanes(page).map(async (id) => (await screenOf(page, id).boundingBox()) as Box));
}

const overlaps = (a: Box, b: Box) =>
  a.x + a.width > b.x + 1 && a.x < b.x + b.width - 1 && a.y + a.height > b.y + 1 && a.y < b.y + b.height - 1;

/** Every pane's canvas has text on it down to its last row, and is the size of its screen. */
async function expectDrawn(page: Page) {
  for (const id of visiblePanes(page)) {
    await expect
      .poll(() =>
        screenOf(page, id).evaluate((screen) => {
          const canvas = screen.querySelector('canvas');
          const ctx = canvas?.getContext('2d');
          if (!canvas || !ctx || !canvas.width || !canvas.height) return 'no canvas';
          const a = canvas.getBoundingClientRect();
          const b = screen.getBoundingClientRect();
          if (Math.abs(a.width - b.width) > 1 || Math.abs(a.height - b.height) > 1) return `canvas ${a.width}x${a.height} in ${b.width}x${b.height}`;
          const lit = (y: number, h: number) => {
            const { data } = ctx.getImageData(0, y, canvas.width, h);
            const at = (i: number) => data[i] + data[i + 1] + data[i + 2];
            let lo = 765;
            let hi = 0;
            for (let i = 0; i < data.length; i += 4) {
              lo = Math.min(lo, at(i));
              hi = Math.max(hi, at(i));
            }
            return hi - lo > 150;
          };
          const h = Math.min(20, canvas.height);
          return lit(0, h) && lit(canvas.height - h, h) ? 'drawn' : 'blank';
        }),
      )
      .toBe('drawn');
  }
}

/** Settled: the same boxes twice in a row. */
async function settled(page: Page) {
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify(await screens(page));
      const same = now === last;
      last = now;
      return same;
    }, { intervals: [300] })
    .toBe(true);
  return (JSON.parse(last) as Box[]).map((b) => ({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }));
}

/** Where every pane is drawn as the keyboard comes up and is moved, and as the window and the split change. */
async function walk(page: Page, renderer: Renderer) {
  const seen: Record<string, Box[]> = {};
  const server = await open(page, renderer);
  await screenOf(page, PANES[0]).waitFor();
  await expect(page.locator('.cellwire').first()).toHaveCount(renderer === 'cells' ? 1 : 0);
  const look = async (name: string) => {
    seen[name] = await settled(page);
    if (renderer === 'cells') await expectDrawn(page);
  };
  await look('opened');
  if (isPhone(page)) {
    await page.getByRole('button', { name: /keyboard/i }).last().click();
    await expect(page.locator('[data-soft-keyboard]')).toBeVisible();
    await look('keyboard');
    await page.setViewportSize({ width: 851, height: 393 });
  }
  for (const spot of SPOTS) {
    const before = server.layouts;
    await page.evaluate(async (s) => {
      const path = '/src/keyboard/placement.ts';
      const loaded = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(path)) ?? path;
      const [edge, align] = s.split('-');
      (await import(/* @vite-ignore */ loaded)).setKeyboardSpot({ edge, align });
    }, spot);
    const keyboard = page.locator(`[data-docked-keyboard="${spot}"]`);
    await expect(keyboard).toBeVisible();
    // The panes keep their old places until the size sent for the new spot is answered.
    await expect.poll(() => server.layouts).toBeGreaterThan(before);
    const kb = (await keyboard.boundingBox()) as Box;
    await expect.poll(async () => (await screens(page)).some((s) => overlaps(s, kb)), { message: spot }).toBe(false);
    await look(spot);
  }
  if (isPhone(page)) return seen;
  server.split = 0.3;
  server.relayout();
  await look('split moved');
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  const before = server.layouts;
  await page.setViewportSize({ width: width - 100, height: height - 60 });
  await expect.poll(() => server.layouts).toBeGreaterThan(before);
  await look('window resized');
  return seen;
}

test('draws, and keeps the panes where the standard one does', async ({ page, browser }, info) => {
  // Every spot of the keyboard, under one renderer and then the other.
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const cells = await walk(page, 'cells');
  const other = await browser.newPage({ ...info.project.use, viewport: info.project.use.viewport });
  const xterm = await walk(other, 'xterm');
  await other.close();
  expect(errors).toEqual([]);
  expect(cells).toEqual(xterm);
});

/** Makes the terminal throw as it opens, as a call the renderer does not have would. */
async function breakTerminal(page: Page, method: 'addEventListener' | 'load') {
  await page.addInitScript((m) => {
    const w = window as unknown as { broken: boolean };
    // The page the harness opens first has no terminal to break yet.
    w.broken = location.search !== '';
    const own = FontFaceSet.prototype[m] as (...args: unknown[]) => unknown;
    (FontFaceSet.prototype as unknown as Record<string, unknown>)[m] = function (this: FontFaceSet, ...args: unknown[]) {
      if (w.broken) throw new TypeError('broken for the test');
      return own.apply(this, args);
    };
  }, method);
}

test('one that fails goes back to the standard one, and says so', async ({ page }) => {
  await breakTerminal(page, 'addEventListener');
  await open(page, 'cells');
  await screenOf(page, PANES[0]).waitFor();
  await expect(page.locator('.cellwire')).toHaveCount(0);
  await expect(page.locator('[data-toaster] [role]')).toHaveCount(1);
  await expect(page.locator('[data-toaster]')).toContainText('set back to standard');
  expect(await page.evaluate(() => localStorage.getItem('hrdle-terminal-renderer'))).toBe('xterm');
  await page.reload();
  await screenOf(page, PANES[0]).waitFor();
  await expect(page.locator('[data-toaster] [role]')).toHaveCount(0);
});

test('a terminal that cannot be drawn at all leaves Settings in reach, and tries again', async ({ page }) => {
  await breakTerminal(page, 'load');
  await open(page, 'cells');
  const failed = page.getByRole('alert').filter({ hasText: 'could not be shown' });
  await expect(failed).toHaveCount(visiblePanes(page).length);
  await page.getByTestId(actionTestId('block-menu')).first().click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Settings' }) });
  await expect(settings).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await page.evaluate(() => { (window as unknown as { broken: boolean }).broken = false; });
  await failed.first().getByRole('button').click();
  await screenOf(page, PANES[0]).waitFor();
});

const saved = (page: Page) => page.evaluate(() => localStorage.getItem('hrdle-terminal-renderer'));

/** Nothing said the fast renderer failed, and it is still the one chosen. */
async function expectStillChosen(page: Page) {
  expect(await saved(page)).toBe('cells');
  await expect(page.locator('[data-toaster] [role]')).toHaveCount(0);
}

test('the standard one failing where the fast one cannot draw leaves the setting alone', async ({ page }) => {
  await breakTerminal(page, 'load');
  await open(page, 'cells', { gl: false });
  await expect(page.getByRole('alert').filter({ hasText: 'This terminal could not be shown' })).toHaveCount(visiblePanes(page).length);
  await expectStillChosen(page);
});

test('the chat failing is the chat, not the renderer', async ({ page }) => {
  await choose(page, 'cells');
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  // A message no version of the server sends, which the list throws on.
  await showConversation(page, [{ id: 'm', role: 'assistant', content: 'x', toolUse: 5 as never }], 'initial-conversation', false);
  const failed = page.getByRole('alert').filter({ hasText: 'could not be shown' });
  await expect(failed).toHaveText(/The chat could not be shown/);
  await expectStillChosen(page);
  await failed.getByRole('button').click();
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  await expect(failed).toHaveCount(0);
});

test('the keyboard failing leaves the terminal and the renderer as they were', async ({ page }) => {
  await page.route('**/src/keyboard/PaneKeyboard.tsx*', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: "const broken = () => { throw new Error('broken for the test'); }; export { broken as PaneKeyboard, broken as usePaneLine };",
    }),
  );
  await open(page, 'cells');
  const failed = page.getByRole('alert').filter({ hasText: 'The keyboard could not be shown' });
  const show = page.getByRole('button', { name: 'Show keyboard' });
  if (isPhone(page)) await show.click();
  await expect(failed).toHaveCount(1);
  await expect.poll(async () => (await failed.boundingBox())?.height ?? Number.POSITIVE_INFINITY).toBeLessThan(120);
  await screenOf(page, PANES[0]).waitFor();
  await expect(page.locator('.cellwire').first()).toBeVisible();
  await expectDrawn(page);
  await expectStillChosen(page);
});
