import { expect, type Page, test } from '@playwright/test';
import { FLAG_ALT_SCREEN, FLAG_KEYFRAME, MSG_FRAME, Writer } from '../../../../shared/cellwire';
import { bootApp } from './fixtures';

/**
 * A finger scrolling the terminal: a flick goes on after it lifts, a finger
 * that came to rest first does not, and the tap after it is a tap. The pane is
 * on the alternate screen, where every row scrolled is a wheel sent to it.
 */

const at = '2026-01-01T00:00:00.000Z';
const SESSION = {
  id: 'demo', name: 'demo', createdAt: at, lastAccessedAt: at, state: 'idle', currentPath: '/home/dev/project',
  blocks: [{ blockId: '%1', isActive: true, currentCommand: 'vim', currentPath: '/home/dev/project' }],
};

function altKeyframe(cols: number, rows: number, seq: number): Buffer {
  const w = new Writer();
  w.u16(1);
  w.u8(MSG_FRAME);
  w.u8(FLAG_KEYFRAME | FLAG_ALT_SCREEN);
  w.u32(seq);
  w.u16(cols);
  w.u16(rows);
  w.u16(0);
  w.u16(0);
  w.u32(0);
  w.u32(0);
  w.varint(0);
  w.varint(0);
  w.varint(0);
  return Buffer.from(w.written());
}

/** One pane on the alternate screen. Returns when each wheel sent to it arrived. */
async function open(page: Page, renderer: 'xterm' | 'cells') {
  const wheels: number[] = [];
  const state = { cells: false, drawn: false };
  await page.addInitScript((renderer) => {
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-terminal-renderer', renderer);
    // The app refuses a WebGL2 that runs in software, which is all a headless browser has.
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: object) {
      return getContext.call(this, type, { ...options, failIfMajorPerformanceCaveat: false });
    } as typeof getContext;
  }, renderer);
  await page.routeWebSocket('**/ws/**', (ws) => {
    let seq = 0;
    let size = { cols: 80, rows: 24 };
    const send = (message: object) => ws.send(JSON.stringify(message));
    const draw = () => {
      const { cols, rows } = size;
      send({ type: 'layout', sessionId: 'demo', layout: { type: 'leaf', x: 0, y: 0, width: cols, height: rows, blockId: 1 }, zoomedPaneId: null, coverApplied: true });
      if (state.cells) ws.send(altKeyframe(cols, rows, ++seq));
      else
        send({
          type: 'viewport',
          sessionId: 'demo',
          viewport: {
            blockId: '%1', cols, rows, lines: Array.from({ length: rows }, (_, i) => `row ${i}`), cursor: { x: 0, y: 0, visible: true },
            modes: { altScreen: true, bracketedPaste: false }, historySize: 0, offset: 0, atTail: true,
          },
        });
      state.drawn = true;
    };
    send({ type: 'sessions-updated', sessions: [SESSION] });
    send({ type: 'ready' });
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe' && msg.sessionId === 'demo') {
        state.cells = msg.cells === true;
        send({ type: 'subscribed', sessionId: 'demo', ...(state.cells ? { cells: true } : {}) });
        if (state.cells) send({ type: 'cells-slot', sessionId: 'demo', blockId: '%1', slot: 1 });
        draw();
      } else if (msg.type === 'resize') {
        size = { cols: msg.cols, rows: msg.rows };
        draw();
      } else if (msg.type === 'request-viewport') draw();
      else if (msg.type === 'ping') send({ type: 'pong', timestamp: msg.timestamp });
      else if (msg.type === 'input' && Buffer.from(msg.data, 'base64').toString().includes('\x1b[<6')) wheels.push(Date.now());
    });
  });
  await bootApp(page, { sessions: [SESSION], ownsWebSocket: true });
  await page.goto('/?workspace=demo');
  await expect(page.locator('.xterm').first()).toBeVisible();
  await expect.poll(() => state.drawn).toBe(true);
  await page.waitForTimeout(500);
  expect(state.cells).toBe(renderer === 'cells');
  return wheels;
}

/** Down over the terminal in steps a frame apart, still for `rest` before it lifts. */
async function drag(page: Page, rest: number) {
  const box = await page.locator('.xterm').first().boundingBox();
  if (!box) throw new Error('no terminal');
  const x = box.x + box.width / 2;
  const y = box.y + 60;
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', to?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: to === undefined ? [] : [{ x, y: to }] });
  await send('touchStart', y);
  for (let i = 1; i <= 8; i++) {
    await send('touchMove', y + i * 20);
    await page.waitForTimeout(12);
  }
  if (rest) await page.waitForTimeout(rest);
  await send('touchEnd');
  await cdp.detach().catch(() => {});
}

test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

for (const renderer of ['xterm', 'cells'] as const) {
  test.describe(renderer === 'cells' ? 'the fast renderer' : 'the standard renderer', () => {
    test('a finger that rested starts no fling, and the next tap opens the keyboard', async ({ page }, info) => {
      const wheels = await open(page, renderer);
      await drag(page, 300);
      expect(wheels.length).toBeGreaterThan(0);
      // What the last move itself scrolled may still be on its way.
      await page.waitForTimeout(100);
      const lifted = wheels.length;
      if (info.project.name === 'responsive-mobile') {
        await page.locator('.xterm').first().tap();
        await expect(page.locator('[data-soft-keyboard]')).toHaveCount(1);
      }
      await page.waitForTimeout(500);
      expect(wheels.length).toBe(lifted);
    });

    test('a flick goes on after the finger lifts, and the next tap stops it', async ({ page }, info) => {
      const wheels = await open(page, renderer);
      await drag(page, 0);
      const lifted = wheels.length;
      await expect.poll(() => wheels.length).toBeGreaterThan(lifted + 5);
      await page.locator('.xterm').first().tap();
      await page.waitForTimeout(100);
      const stopped = wheels.length;
      await page.waitForTimeout(500);
      expect(wheels.length).toBe(stopped);
      if (info.project.name === 'responsive-mobile') await expect(page.locator('[data-soft-keyboard]')).toHaveCount(0);
    });
  });
}
