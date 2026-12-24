import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { FLAG_CURSOR_VISIBLE, FLAG_KEYFRAME, MSG_FRAME, SEG_NARROW, Writer } from '../../../../shared/cellwire';
import { coverFit } from '../../../../shared/pane-cover';
import type { PaneCover } from '../../../../shared/types';
import { actionTestId } from '../../../src/actions/sessionActions';
import { answerSubscribe, bootApp, openChatView, showConversation } from './fixtures';

/**
 * What draws the terminals: the page's own cells, or xterm.js where cells
 * cannot be. Both open, draw and give way to the keyboard at the same places,
 * and cells that fail leave the page to xterm.js rather than taking it along.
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

const HISTORY = 500;

/** The rows on screen with the pane scrolled up by `offset`, each numbered so that where it is scrolled to can be read. */
function linesOf(slot: number, cols: number, rows: number, offset: number): string[] {
  return Array.from({ length: rows }, (_, row) => `pane ${slot} line ${HISTORY - offset + row} `.repeat(cols).slice(0, cols));
}

/** A whole screen of `cols` x `rows`, as the server sends a keyframe. */
function keyframe(slot: number, cols: number, rows: number, seq: number, offset: number): Buffer {
  const w = new Writer();
  w.u16(slot);
  w.u8(MSG_FRAME);
  w.u8(FLAG_KEYFRAME | FLAG_CURSOR_VISIBLE);
  w.u32(seq);
  w.u16(cols);
  w.u16(rows);
  w.u16(0);
  w.u16(0);
  w.u32(HISTORY);
  w.u32(offset);
  w.varint(0);
  w.varint(0);
  w.varint(rows);
  for (const [row, line] of linesOf(slot, cols, rows, offset).entries()) {
    const text = Buffer.from(line);
    w.varint(row);
    w.varint(0);
    w.varint(1);
    w.varint(SEG_NARROW);
    w.varint(text.length);
    w.append(text);
  }
  return Buffer.from(w.written());
}

function viewport(slot: number, cols: number, rows: number, offset: number): string {
  return JSON.stringify({
    type: 'viewport',
    sessionId: 'demo',
    blockId: `%${slot}`,
    viewport: {
      blockId: `%${slot}`,
      cols,
      rows,
      lines: linesOf(slot, cols, rows, offset),
      cursor: { x: 0, y: 0, visible: offset === 0 },
      modes: { altScreen: false },
      historySize: HISTORY,
      offset,
      atTail: offset === 0,
    },
  });
}

/** Answers as the server does, the panes split at `split` and drawn in cells when they were asked for. */
async function serve(page: Page) {
  const server = {
    split: 0.5,
    layouts: 0,
    /** Whether the page has been laid out at a size of its own. Until then the panes have the server's. */
    sized: false,
    relayout: () => {},
    typed: [] as string[],
    /** False for a server from before cells. */
    cells: true,
    subscribes: 0,
    /** How many whole screens to come are cut short. */
    broken: 0,
  };
  await page.routeWebSocket('**/ws/**', (ws: WebSocketRoute) => {
    let cells = false;
    let seq = 0;
    let zoomed = false;
    let size = { cols: 157, rows: 39, cover: undefined as PaneCover | undefined };
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [SESSION] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    const shown = new Map<number, { cols: number; rows: number }>();
    const draw = (slot: number, offset: number) => {
      const at = shown.get(slot);
      if (!at) return;
      if (!cells) ws.send(viewport(slot, at.cols, at.rows, offset));
      else if (server.broken > 0) {
        server.broken--;
        const frame = keyframe(slot, at.cols, at.rows, ++seq, offset);
        ws.send(frame.subarray(0, frame.length / 2));
      } else ws.send(keyframe(slot, at.cols, at.rows, ++seq, offset));
    };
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
        shown.set(c.blockId, at);
        draw(c.blockId, 0);
      }
    };
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe' && msg.sessionId === 'demo') {
        server.subscribes++;
        cells = answerSubscribe(ws, server.cells ? msg : { ...msg, cells: false }, PANES);
        server.relayout = layout;
        layout();
      } else if (msg.type === 'resize') {
        size = { cols: msg.cols, rows: msg.rows, cover: msg.cover };
        layout();
        server.sized = true;
      } else if (msg.type === 'input') {
        server.typed.push(`${msg.blockId} ${Buffer.from(msg.data, 'base64')}`);
      } else if (msg.type === 'request-viewport') {
        draw(Number(msg.blockId.slice(1)), Math.max(0, Math.min(HISTORY, msg.offset)));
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

/** A page without the WebGL2 cells are drawn with. */
async function withoutGl(page: Page) {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: object) {
      return type.startsWith('webgl') ? null : getContext.call(this, type, options);
    } as typeof getContext;
  });
}

async function open(page: Page, renderer: Renderer) {
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-language', 'en');
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
  });
  const server = await serve(page);
  await bootApp(page, { sessions: [SESSION], ownsWebSocket: true });
  // Cells are what a page draws unless something is in the way.
  await page.goto(`/?workspace=demo${renderer === 'xterm' ? '&renderer=xterm' : ''}`);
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
  await expect.poll(() => server.sized, { timeout: 30_000 }).toBe(true);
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

const toasts = (page: Page) => page.locator('[data-toaster] [role]');
const failures = (page: Page) => page.evaluate(() => localStorage.getItem('hrdle-cell-renderer-failures'));

/** Drawn by `renderer`, in every pane. */
async function expectDrawnBy(page: Page, renderer: Renderer) {
  await screenOf(page, PANES[0]).waitFor();
  await expect(page.locator('.cellwire')).toHaveCount(renderer === 'cells' ? visiblePanes(page).length : 0);
}

/** Fell back in front of the person, and said so once. */
async function expectFellBack(page: Page) {
  await expectDrawnBy(page, 'xterm');
  await expect(toasts(page)).toHaveCount(1);
  await expect(page.locator('[data-toaster]')).toContainText('drawn another way');
}

test('cells that fail leave the page to xterm.js, and a device where they keep failing starts there', async ({ page }) => {
  await breakTerminal(page, 'addEventListener');
  await open(page, 'cells');
  await expectFellBack(page);
  // Tried again on the next load, which is the second in a row.
  await page.goto('/?workspace=demo');
  await expectFellBack(page);
  expect(Object.keys(JSON.parse((await failures(page)) ?? '{}')).sort()).toEqual(['at', 'version']);
  await page.goto('/?workspace=demo');
  await expectDrawnBy(page, 'xterm');
  await expect(toasts(page)).toHaveCount(0);
});

for (const [name, setUp] of [
  ['a page without WebGL2', async (page: Page) => withoutGl(page)],
  ['a server that sends no cells', async () => {}],
] as const) {
  test(`${name} draws, types and scrolls with xterm.js, and says nothing`, async ({ page }, info) => {
    await setUp(page);
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
    const server = await serve(page);
    server.cells = name !== 'a server that sends no cells';
    await bootApp(page, { sessions: [SESSION], ownsWebSocket: true });
    await page.goto('/?workspace=demo');
    await expectDrawnBy(page, 'xterm');
    await settled(page);
    await page.locator(`[data-block-id="${PANES[0]}"] .xterm-helper-textarea`).focus();
    await page.keyboard.press('a');
    await expect.poll(() => server.typed.at(-1)).toBe('%1 a');
    if (!info.project.use.isMobile) {
      await screenOf(page, PANES[0]).hover();
      await page.mouse.wheel(0, -400);
      await expect(page.locator(`[data-block-id="${PANES[0]}"]`).getByText(/^\[\d+\/\d+\]$/)).toBeVisible();
    }
    await expect(toasts(page)).toHaveCount(0);
    expect(await failures(page)).toBeNull();
  });
}

/** Keeps every WebGL2 context the page makes, so that a test can take them away. */
async function holdContexts(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { contexts: WebGL2RenderingContext[]; noMore: boolean };
    w.contexts = [];
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: object) {
      if (type === 'webgl2' && w.noMore) return null;
      const made = getContext.call(this, type, options);
      if (type === 'webgl2' && made) w.contexts.push(made as WebGL2RenderingContext);
      return made;
    } as typeof getContext;
  });
  return (noMore = false) =>
    page.evaluate((noMore) => {
      const w = window as unknown as { contexts: WebGL2RenderingContext[]; noMore: boolean };
      w.noMore = noMore;
      for (const gl of w.contexts.splice(0)) gl.getExtension('WEBGL_lose_context')?.loseContext();
    }, noMore);
}

test('a lost WebGL context is made again and drawn from', async ({ page }) => {
  const lose = await holdContexts(page);
  const said: string[] = [];
  page.on('console', (m) => said.push(m.text()));
  const server = await open(page, 'cells');
  await expectDrawnBy(page, 'cells');
  await expectDrawn(page);
  await lose();
  await expect.poll(() => said.filter((t) => t.includes('context made again')).length).toBe(1);
  // Cleared, so that what is there afterwards was drawn afterwards.
  await page.evaluate(() => {
    for (const c of document.querySelectorAll<HTMLCanvasElement>('.cellwire canvas')) c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
  });
  server.split = 0.4;
  server.relayout();
  await settled(page);
  await expectDrawn(page);
  await expectDrawnBy(page, 'cells');
  await expect(toasts(page)).toHaveCount(0);
});

test('a WebGL context that cannot be made again leaves the page to xterm.js', async ({ page }) => {
  const lose = await holdContexts(page);
  await open(page, 'cells');
  await expectDrawnBy(page, 'cells');
  await lose(true);
  await expectFellBack(page);
});

test('a WebGL context lost over and over leaves the page to xterm.js', async ({ page }) => {
  const lose = await holdContexts(page);
  const said: string[] = [];
  page.on('console', (m) => said.push(m.text()));
  await open(page, 'cells');
  await expectDrawnBy(page, 'cells');
  for (const again of [1, 2]) {
    await lose();
    await expect.poll(() => said.filter((t) => t.includes('context made again')).length).toBe(again);
  }
  await lose();
  await expectFellBack(page);
});

test('a frame that cannot be read is asked for again, and a second one leaves the page to xterm.js', async ({ page }) => {
  const server = await open(page, 'cells');
  await expectDrawnBy(page, 'cells');
  await expectDrawn(page);
  const before = server.subscribes;
  server.broken = 1;
  server.relayout();
  await expect.poll(() => server.subscribes).toBe(before + 1);
  await expectDrawn(page);
  await expectDrawnBy(page, 'cells');
  await expect(toasts(page)).toHaveCount(0);
  server.broken = 100;
  server.relayout();
  await expectFellBack(page);
  // One more for each pane, then one for text.
  expect(server.subscribes - before).toBeLessThanOrEqual(2 + visiblePanes(page).length);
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

/** Nothing said that drawing cells failed. */
async function expectNotBlamed(page: Page) {
  expect(await failures(page)).toBeNull();
  await expect(toasts(page)).toHaveCount(0);
}

test('xterm.js failing where cells cannot be drawn is not put down to cells', async ({ page }) => {
  await breakTerminal(page, 'load');
  await withoutGl(page);
  await open(page, 'cells');
  await expect(page.getByRole('alert').filter({ hasText: 'This terminal could not be shown' })).toHaveCount(visiblePanes(page).length);
  await expectNotBlamed(page);
});

test('the chat failing is the chat, not the renderer', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  // A message no version of the server sends, which the list throws on.
  await showConversation(page, [{ id: 'm', role: 'assistant', content: 'x', toolUse: 5 as never }], 'initial-conversation', false);
  const failed = page.getByRole('alert').filter({ hasText: 'could not be shown' });
  await expect(failed).toHaveText(/The chat could not be shown/);
  await expectNotBlamed(page);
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
  await expectNotBlamed(page);
});

/** Keeps what is copied, in the order it was. */
async function keepCopies(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { copies: string[] };
    w.copies = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => void w.copies.push(text) } });
  });
  return () => page.evaluate(() => (window as unknown as { copies: string[] }).copies);
}

/** Fingers on the first pane, `at` from its middle. */
async function fingers(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const box = (await screenOf(page, PANES[0]).boundingBox()) as Box;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  return async (type: 'touchStart' | 'touchMove' | 'touchEnd', ...at: [number, number][]) => {
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], id) => ({ x: middle.x + x, y: middle.y + y, id })) });
    // A frame between moves, as a real finger leaves.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
}

/** What each touch gesture leaves on the screen. */
async function touches(page: Page, renderer: Renderer) {
  const copies = await keepCopies(page);
  await open(page, renderer);
  await screenOf(page, PANES[0]).waitFor();
  await settled(page);
  const seen: Record<string, unknown> = {};
  const touch = await fingers(page);
  const pane = page.locator(`[data-block-id="${PANES[0]}"]`);

  await touch('touchStart', [0, 6]);
  // Not a fixed wait: a busy page can take the move before its own long press, which ends it.
  await expect(page.getByText('Selection Mode')).toBeVisible();
  await touch('touchMove', [30, 26]);
  await touch('touchEnd');
  const handles = await page.locator('[data-selection-control]').filter({ hasText: /^[SE]$/ }).all();
  const selected = (await Promise.all(handles.map((h) => h.boundingBox()))).flatMap((b) => (b ? [b.x, b.y] : []));
  await page.getByRole('button', { name: /copy/i }).first().click();
  await expect.poll(async () => (await copies()).length).toBeGreaterThan(0);
  const text = (await copies()).at(-1);

  // Slow enough at the end that nothing keeps scrolling after it.
  await touch('touchStart', [0, -60]);
  // Off at once: the first few pixels are not reported as a move, and a finger that rests selects.
  for (let y = -36; y <= 60; y += 3) await touch('touchMove', [0, y]);
  await page.waitForTimeout(150);
  seen.scroll = await pane.getByText(/^\[\d+\/\d+\]$/).textContent();
  await touch('touchEnd');

  const spread = async (from: number, to: number) => {
    const step = from < to ? 8 : -8;
    for (let d = from; d !== to + step; d += step) await touch('touchMove', [-d / 2, 0], [d / 2, 0]);
    return pane.getByText(/^\d+px$/).textContent();
  };
  await touch('touchStart', [-40, 0], [40, 0]);
  seen.pinch = [await spread(80, 152), await spread(152, 80), await spread(80, 120)];
  await touch('touchEnd');
  // The last size sent is answered a moment after the fingers leave; until then a screen is wider than its pane.
  await expect
    .poll(async () => {
      const [screen, room] = await Promise.all([screenOf(page, PANES[0]).boundingBox(), pane.boundingBox()]);
      return !!screen && !!room && screen.width <= room.width && screen.width > room.width * 0.9;
    })
    .toBe(true);
  seen.pinched = await settled(page);
  if (renderer === 'cells') {
    await expectDrawn(page);
    // Redrawn at the new size, not the old one stretched.
    const density = () => screenOf(page, PANES[0]).locator('canvas').evaluate((c: HTMLCanvasElement) => c.width / c.getBoundingClientRect().width / devicePixelRatio);
    await expect.poll(density).toBeCloseTo(1, 1);
  }
  return { seen, selected, text };
}

test('touch does the same with either renderer', async ({ page, browser }, info) => {
  test.skip(!info.project.use.hasTouch, 'needs a touch screen');
  // Two pages, and some eighty moves that each wait for a frame.
  test.setTimeout(150_000);
  const cells = await touches(page, 'cells');
  const other = await browser.newPage({ ...info.project.use, viewport: info.project.use.viewport });
  const xterm = await touches(other, 'xterm');
  await other.close();
  expect(xterm.seen.pinch).toEqual(['27px', '14px', '21px']);
  expect(cells.seen).toEqual(xterm.seen);
  // The same cells, by where the two handles are and by what they copied.
  expect(cells.selected).toHaveLength(4);
  for (const [i, at] of cells.selected.entries()) expect(Math.abs(at - xterm.selected[i])).toBeLessThan(2);
  expect(cells.text).toMatch(/line \d+ pane 1/);
  // xterm.js keeps the spaces a row ends in.
  const trimmed = (text?: string) => text?.replace(/ +$/gm, '');
  expect(trimmed(xterm.text)).toBe(trimmed(cells.text));
});

/** What the mouse has copied after a drag, and after a click and a move with no button held. */
async function mouse(page: Page, renderer: Renderer) {
  const copies = await keepCopies(page);
  await open(page, renderer);
  const screen = screenOf(page, PANES[0]);
  await screen.waitFor();
  await settled(page);
  const { x, y } = (await screen.boundingBox()) as Box;
  await page.mouse.move(x + 4, y + 100);
  await page.mouse.down();
  await page.mouse.move(x + 150, y + 100, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await copies()).length).toBeGreaterThan(0);
  const dragged = await copies();
  await page.mouse.click(x + 150, y + 200);
  const before = (await copies()).length;
  await page.mouse.move(x + 150, y + 300, { steps: 5 });
  return { dragged, moved: (await copies()).length - before };
}

test('the mouse selects only while its button is held, with either renderer', async ({ page, browser }, info) => {
  test.skip(!!info.project.use.hasTouch, 'needs a mouse');
  const cells = await mouse(page, 'cells');
  const other = await browser.newPage({ ...info.project.use, viewport: info.project.use.viewport });
  const xterm = await mouse(other, 'xterm');
  await other.close();
  expect(cells).toEqual({ dragged: [expect.stringMatching(/pane 1 line/)], moved: 0 });
  expect(cells).toEqual(xterm);
});

for (const renderer of ['cells', 'xterm'] as const) {
  test(`a pane pressed with the mouse is the one typed into, drawn by ${renderer}`, async ({ page }, info) => {
    test.skip(!!info.project.use.hasTouch, 'needs a mouse');
    const server = await open(page, renderer);
    await screenOf(page, PANES[1]).waitFor();
    await settled(page);
    const [one, two] = (await screens(page)).map((b) => ({ x: b.x + 40, y: b.y + 60 }));
    const types = async (key: string, pane: string) => {
      await page.keyboard.press(key);
      await expect.poll(() => server.typed.at(-1)).toBe(`${pane} ${key}`);
    };
    await page.mouse.click(one.x, one.y);
    await types('a', '%1');
    await page.mouse.move(one.x, one.y);
    await page.mouse.down();
    await page.mouse.move(one.x + 100, one.y + 40, { steps: 4 });
    await page.mouse.up();
    await types('b', '%1');
    await page.mouse.click(two.x, two.y);
    await types('c', '%2');
    await page.mouse.click(one.x, one.y);
    await types('d', '%1');
  });
}

/** What a second and a third press, a Shift+click and a right click take. */
async function presses(page: Page, renderer: Renderer) {
  const copies = await keepCopies(page);
  await open(page, renderer);
  const screen = screenOf(page, PANES[0]);
  await screen.waitFor();
  await settled(page);
  const { x, y } = (await screen.boundingBox()) as Box;
  const last = async (n: number) => {
    await expect.poll(async () => (await copies()).length).toBeGreaterThanOrEqual(n);
    return (await copies()).at(-1);
  };
  const seen: Record<string, unknown> = {};
  await page.mouse.dblclick(x + 60, y + 100);
  seen.word = await last(1);
  // Apart from it in time and place, or it would be a third press.
  await page.waitForTimeout(600);
  await page.mouse.click(x + 60, y + 200, { clickCount: 3 });
  const line = await last(2);
  seen.line = line;
  await page.waitForTimeout(600);
  await page.mouse.click(x + 60, y + 60);
  await page.keyboard.down('Shift');
  await page.mouse.click(x + 200, y + 60);
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await copies()).at(-1)).not.toBe(line);
  seen.reached = ((await copies()).at(-1) ?? '').length;
  const text = (await copies()).at(-1);
  // The browser's menu copies what the field under the pointer holds.
  await page.mouse.click(x + 100, y + 60, { button: 'right' });
  const field = page.locator(`[data-block-id="${PANES[0]}"] .xterm-helper-textarea`);
  await expect(field).toHaveValue(text ?? '');
  await expect(field).toBeFocused();
  seen.menu = await field.evaluate(
    (ta: HTMLTextAreaElement, at) => document.elementFromPoint(at.x, at.y) === ta && ta.selectionEnd - ta.selectionStart === ta.value.length,
    { x: x + 100, y: y + 60 },
  );
  await page.keyboard.press('Escape');
  return seen;
}

test('a drag from where the menu was opened selects', async ({ page }, info) => {
  test.skip(!!info.project.use.hasTouch, 'needs a mouse');
  const copies = await keepCopies(page);
  await open(page, 'cells');
  const screen = screenOf(page, PANES[0]);
  await screen.waitFor();
  await settled(page);
  const { x, y } = (await screen.boundingBox()) as Box;
  await page.mouse.click(x + 60, y + 100, { button: 'right' });
  await page.mouse.down();
  await page.mouse.move(x + 200, y + 100, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await copies()).at(-1)?.length ?? 0).toBeGreaterThan(5);
});

test('presses take words and lines, reach and offer a copy alike with either renderer', async ({ page, browser }, info) => {
  test.skip(!!info.project.use.hasTouch, 'needs a mouse');
  const cells = await presses(page, 'cells');
  const other = await browser.newPage({ ...info.project.use, viewport: info.project.use.viewport });
  const xterm = await presses(other, 'xterm');
  await other.close();
  expect(cells).toMatchObject({ word: expect.stringMatching(/^(pane|line|1|\d{3})$/), line: expect.stringMatching(/^pane 1 line/), menu: true });
  // xterm.js counts from the nearer side of a cell, so it may reach one less.
  expect(Math.abs((cells.reached as number) - (xterm.reached as number))).toBeLessThanOrEqual(1);
  expect({ ...cells, reached: 0 }).toEqual({ ...xterm, reached: 0 });
});

test('a word being composed is shown at the cursor, and sent once it is chosen', async ({ page }, info) => {
  test.skip(!!info.project.use.hasTouch, 'the field takes no typing where our own keyboard is');
  const server = await open(page, 'cells');
  await screenOf(page, PANES[0]).waitFor();
  await settled(page);
  await page.locator(`[data-block-id="${PANES[0]}"] .xterm-helper-textarea`).focus();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'にほんご', selectionStart: 4, selectionEnd: 4 });
  await expect(page.getByTestId('preedit')).toHaveText('にほんご');
  expect(server.typed).toEqual([]);
  await cdp.send('Input.insertText', { text: '日本語' });
  await expect(page.getByTestId('preedit')).toHaveCount(0);
  await expect.poll(() => server.typed).toEqual(['%1 日本語']);
});

test('only a glyph its font draws in color keeps its own', async ({ page }) => {
  await page.goto('/');
  // Agents mark their lines with some of these, and white ones vanish on a light theme.
  const wrong = await page.evaluate(async () => {
    const { GlyphAtlas } = (await import('/src/cellwire/atlas.ts' as string)) as typeof import('../../../src/cellwire/atlas');
    let inColor = false;
    const sink = {
      destroy() {},
      write(_x: number, _y: number, _w: number, _h: number, px: ArrayLike<number>) {
        inColor = false;
        // White premultiplied: every channel is the alpha.
        for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 127 && Math.min(px[i], px[i + 1], px[i + 2]) < px[i + 3] * 0.9) inColor = true;
      },
    };
    const atlas = new GlyphAtlas(sink, { cellW: 16, cellH: 32, fontPx: 26, family: 'monospace' });
    return ['\u23fa', '\u2733', '\u2714', '\u{1f600}'].filter((sign) => {
      const slot = atlas.slot(sign, 0, true);
      return atlas.isColored(slot) !== inColor;
    });
  });
  expect(wrong).toEqual([]);
});
