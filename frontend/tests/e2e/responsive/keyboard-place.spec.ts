import { expect, test, type Page } from '@playwright/test';
import { coverFit } from '../../../../shared/pane-cover';
import type { PaneCover } from '../../../../shared/types';
import { answerSubscribe, bootApp } from './fixtures';

// The tablet's keyboard over the panes, against a socket that answers as the
// server does: each pane a resize's cover reaches is given the widest part of
// it the cover leaves (`coverFit`), and the layout says it applied the cover.

/** Two panes side by side in a window `cols` x `rows`, fitted round `cover`. */
function twoPanes(cols: number, rows: number, cover?: PaneCover, share = 0.5) {
  const left = Math.round((cols - 1) * share);
  const leaf = (blockId: number, x: number, width: number) => {
    const fit = coverFit({ x, y: 0, width, height: rows }, cols, rows, cover);
    return { type: 'leaf', x, y: 0, width, height: rows, blockId, ...(fit ? { fit } : {}) };
  };
  return {
    type: 'horizontal',
    x: 0,
    y: 0,
    width: cols,
    height: rows,
    children: [leaf(1, 0, left), leaf(2, left + 1, cols - left - 1)],
  };
}

const SESSION = {
  id: 'demo',
  name: 'demo',
  instanceId: 'demo-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastAccessedAt: '2026-01-01T00:00:00.000Z',
  state: 'idle',
  currentPath: '/home/dev/project',
  theme: 'default',
  blocks: [
    { blockId: '%1', isActive: true, currentCommand: 'zsh', currentPath: '/home/dev/project' },
    { blockId: '%2', isActive: false, currentCommand: 'zsh', currentPath: '/home/dev/project' },
  ],
};

interface ServeOptions {
  coverApplied: boolean;
  /** Filled with what each resize said of the cover, null for none. */
  resizes?: (PaneCover | null)[];
}

async function serve(page: Page, opts: ServeOptions): Promise<PaneCover[]> {
  const covers: PaneCover[] = [];
  // The session's, not a connection's: a page that subscribes again is answered
  // with the size it last sent, as the server does.
  let share = 0.5;
  let last: { cols: number; rows: number; cover?: PaneCover } = { cols: 157, rows: 39 };
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [SESSION] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    const layout = (cols: number, rows: number, cover?: PaneCover) => {
      last = { cols, rows, cover };
      ws.send(
        JSON.stringify({
          type: 'layout',
          sessionId: 'demo',
          layout: twoPanes(cols, rows, opts.coverApplied ? cover : undefined, share),
          zoomedPaneId: null,
          ...(opts.coverApplied ? { coverApplied: true } : {}),
        }),
      );
    };
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe' && msg.sessionId === 'demo') {
        answerSubscribe(ws, msg, ['%1', '%2']);
        layout(last.cols, last.rows, last.cover);
      } else if (msg.type === 'resize') {
        opts.resizes?.push(msg.cover ?? null);
        if (msg.cover) covers.push(msg.cover);
        layout(msg.cols, msg.rows, msg.cover);
      } else if (msg.type === 'set-split-ratios') {
        share = msg.entries[0].ratio;
        layout(last.cols, last.rows, msg.cover === undefined ? last.cover : (msg.cover ?? undefined));
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
      }
    });
  });
  return covers;
}

async function open(
  page: Page,
  opts: ServeOptions & { spot?: string; size?: string },
): Promise<PaneCover[]> {
  await page.addInitScript(
    ({ spot, size }) => {
      localStorage.setItem('hrdle-tablet-keyboard-spot', spot);
      localStorage.setItem('hrdle-tablet-keyboard-size', size);
      localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
    },
    { spot: opts.spot ?? 'bottom-right', size: opts.size ?? 'medium' },
  );
  const covers = await serve(page, opts);
  await bootApp(page, { sessions: [SESSION], ownsWebSocket: true });
  await page.goto('/?workspace=demo');
  await page.locator('[data-block-id="%2"] .xterm-screen').waitFor();
  return covers;
}

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x + a.width > b.x + 1 && a.x < b.x + b.width - 1 && a.y + a.height > b.y + 1 && a.y < b.y + b.height - 1;

async function screens(page: Page) {
  return Promise.all(
    ['%1', '%2'].map(async (id) => (await page.locator(`[data-block-id="${id}"] .xterm-screen`).boundingBox()) as Box),
  );
}

// Each pane's strip, which goes with its grid and must stay clear too.
async function strips(page: Page) {
  return Promise.all(
    ['%1', '%2'].map(async (id) => (await page.locator(`[data-block-id="${id}"] [data-pane-rail]`).boundingBox()) as Box),
  );
}

test.describe('keyboard over the panes', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 700, "the tablet's keyboard; a phone has its own");

  test('at the bottom right, only the pane under it shrinks, to above it', async ({ page }) => {
    const covers = await open(page, { coverApplied: true });
    const keyboard = page.locator('[data-docked-keyboard="bottom-right"]');
    await expect(keyboard).toBeVisible();
    await expect.poll(() => covers.length).toBeGreaterThan(0);
    const cover = covers[covers.length - 1];
    expect(cover.edge).toBe('bottom');
    // From inside the window to its right edge, which only the right pane reaches.
    expect(cover.col0).toBeGreaterThan(0);
    expect(cover.col1).toBeGreaterThan(cover.col0);

    const kb = (await keyboard.boundingBox()) as Box;
    await expect.poll(async () => (await screens(page)).some((s) => overlaps(s, kb))).toBe(false);
    // The left pane is beside the keyboard and still reaches below its top.
    const [left] = await screens(page);
    expect(left.y + left.height).toBeGreaterThan(kb.y);
  });

  test('a divider dragged past its edge shows the sizes the release gives', async ({ page }) => {
    test.slow();
    const covers = await open(page, { coverApplied: true });
    await expect.poll(() => covers.length).toBeGreaterThan(0);
    const kb = (await page.locator('[data-docked-keyboard="bottom-right"]').boundingBox()) as Box;
    const sizes = () =>
      page.evaluate(() =>
        ['%1', '%2'].map(
          (id) =>
            [...document.querySelectorAll(`[data-block-id="${id}"] *`)].find(
              (e) => e.childElementCount === 0 && /^\d+×\d+$/.test(e.textContent ?? ''),
            )?.textContent,
        ),
      );
    const seam = page.locator('[data-divider] > div');
    const dragTo = async (x: number) => {
      const at = (await seam.boundingBox()) as Box;
      const y = at.y + 60;
      await page.mouse.move(at.x + at.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(x, y, { steps: 4 });
      await page.waitForTimeout(60);
    };
    // Past a resize that would follow the release, and the layout it brings.
    const letGo = async () => {
      await page.mouse.up();
      await page.waitForTimeout(500);
    };
    // The cells it covers change with the divider for a pixel or two in each
    // cell, so every pixel of one is tried, each from clear of the keyboard.
    for (let off = 4; off < 13; off++) {
      await dragTo(kb.x - 60);
      await letGo();
      await dragTo(kb.x + off);
      const held = await sizes();
      expect(held.every(Boolean)).toBe(true);
      await letGo();
      expect(await sizes(), `let go ${off}px past the keyboard's edge`).toEqual(held);
    }
  });

  test('dragged to the top left, it settles there and is sent once let go', async ({ page }) => {
    const covers = await open(page, { coverApplied: true });
    await expect.poll(() => covers.length).toBeGreaterThan(0);
    const handle = (await page.locator('[data-keyboard-handle]').boundingBox()) as Box;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(200, 200, { steps: 8 });
    await page.waitForTimeout(500);
    const during = covers.length;
    await page.mouse.up();

    const keyboard = page.locator('[data-docked-keyboard="top-left"]');
    await expect(keyboard).toBeVisible();
    await expect.poll(() => covers.length).toBeGreaterThan(during);
    expect(covers.slice(0, during).every((c) => c.edge === 'bottom')).toBe(true);
    expect(covers[covers.length - 1]).toMatchObject({ edge: 'top', col0: 0 });

    const kb = (await keyboard.boundingBox()) as Box;
    await expect.poll(async () => (await screens(page)).some((s) => overlaps(s, kb))).toBe(false);
    await expect.poll(async () => (await strips(page)).some((s) => overlaps(s, kb))).toBe(false);
  });

  test('the dashboard changing sides under it sends the cover the panes have now', async ({ page }) => {
    const resizes: (PaneCover | null)[] = [];
    await open(page, { coverApplied: true, resizes });
    await page.getByTestId('action-dashboard').click();
    const panel = page.locator('[data-dashboard-panel]');
    await expect(panel).toHaveAttribute('data-dashboard-panel', 'right');
    const keyboard = page.locator('[data-docked-keyboard]');
    await expect.poll(async () => overlaps((await keyboard.boundingBox()) as Box, (await panel.boundingBox()) as Box)).toBe(true);
    await page.waitForTimeout(800);
    const over = resizes.length;
    // None where the dashboard is wide enough to hold the whole keyboard.
    const before = resizes[over - 1];

    await page.locator('[data-dashboard-handle]').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(panel).toHaveAttribute('data-dashboard-panel', 'left');
    // The keyboard is still at the screen's right, now over the panes alone.
    await expect.poll(() => resizes.length).toBeGreaterThan(over);
    const width = (c: PaneCover | null) => (c ? c.col1 - c.col0 : 0);
    expect(width(resizes[resizes.length - 1])).toBeGreaterThan(width(before));
    const kb = (await keyboard.boundingBox()) as Box;
    expect(overlaps(kb, (await panel.boundingBox()) as Box)).toBe(false);
    await expect.poll(async () => (await screens(page)).some((s) => overlaps(s, kb))).toBe(false);
  });

  // With files open too, the pane column is narrower than the keyboard under
  // 1046, 1122 and 1222: up to that, from 1040, the least that holds all
  // three, and once past it.
  for (const { size, spot, widths } of [
    { size: 'small', spot: 'bottom-left', widths: [1040] },
    { size: 'medium', spot: 'bottom-center', widths: [1040, 1118] },
    { size: 'large', spot: 'bottom-left', widths: [1040, 1180, 1218, 1226] },
  ]) {
    test(`${size}, no pane is left under it with the dashboard and the files open`, async ({ page }) => {
      test.skip(test.info().project.name === 'responsive-pc', 'sets its own widths');
      await page.setViewportSize({ width: 1280, height: 820 });
      await open(page, { coverApplied: true, size, spot });
      // After the app's own stubs, which would answer first otherwise.
      await page.route('**/api/files/**', (route) => {
        const list = new URL(route.request().url()).pathname.endsWith('/list');
        return route.fulfill({ json: list ? { path: '/home/dev/project', parentPath: '/home/dev', files: [] } : { changes: [] } });
      });
      const slot = page.locator('[data-docked-keyboard]');
      // What is drawn, which can be wider than the slot the cover is measured by.
      const drawn = slot.locator('> div');
      const files = page.locator('[data-file-viewer="docked"]');
      const panel = page.locator('[data-dashboard-panel]');
      await page.getByTestId('action-dashboard').click();
      await page.getByTestId('action-files').click();
      await expect(files).toBeVisible();
      const wrong: string[] = [];
      const check = async (side: string, width: number) => {
        await page.setViewportSize({ width, height: 820 });
        // Long enough for the resize and the layout that answers it.
        await page.waitForTimeout(700);
        const problems = async () => {
          const kb = (await drawn.boundingBox()) as Box;
          const measured = (await slot.boundingBox()) as Box;
          return [
            Math.abs(kb.width - measured.width) > 1 && `drawn ${kb.width} wide, measured ${measured.width}`,
            (await screens(page)).some((s) => overlaps(s, kb)) && 'over a pane',
            overlaps((await files.boundingBox()) as Box, kb) && 'over the files',
          ].filter(Boolean);
        };
        let found = await problems();
        for (let i = 0; found.length && i < 5; i++) {
          await page.waitForTimeout(300);
          found = await problems();
        }
        if (found.length) wrong.push(`${side}, ${width}: ${found.join(', ')}`);
      };
      await page.locator('[data-dashboard-handle]').focus();
      await page.keyboard.press('ArrowLeft');
      await expect(panel).toHaveAttribute('data-dashboard-panel', 'left');
      for (const width of widths) await check('left', width);
      await page.keyboard.press('ArrowRight');
      await expect(panel).toHaveAttribute('data-dashboard-panel', 'right');
      await check('right', widths[0]);
      expect(wrong).toEqual([]);
    });
  }

  test('its size is the setting: small is narrower than large', async ({ page, browser }) => {
    await open(page, { coverApplied: true, size: 'small' });
    const small = (await page.locator('[data-docked-keyboard]').boundingBox())?.width ?? 0;
    const other = await browser.newPage({ viewport: page.viewportSize() ?? undefined });
    await open(other, { coverApplied: true, size: 'large' });
    const large = (await other.locator('[data-docked-keyboard]').boundingBox())?.width ?? 0;
    await other.close();
    expect(Math.round(small)).toBe(326);
    expect(Math.round(large)).toBe(502);
  });

  test('a server that does not apply covers gets it below the panes instead', async ({ page }) => {
    await open(page, { coverApplied: false });
    const kb = (await page.locator('[data-docked-keyboard]').boundingBox()) as Box;
    // One reading of both, so neither is of a layout the other did not see.
    const problems = async () => {
      const drawn = await screens(page);
      return [
        drawn.some((s) => overlaps(s, kb)) && 'a pane under the keyboard',
        drawn[0].y + drawn[0].height > kb.y + 1 && 'the left pane not above it',
      ].filter(Boolean);
    };
    await expect.poll(problems).toEqual([]);
  });

  test('below the panes it keeps to their column, whichever side the dashboard is', async ({ page }) => {
    await page.setViewportSize({ width: 810, height: 1080 });
    await open(page, { coverApplied: false, size: 'large' });
    await page.getByTestId('action-dashboard').click();
    const panel = page.locator('[data-dashboard-panel]');
    for (const side of ['left', 'right']) {
      await page.locator('[data-dashboard-handle]').focus();
      await page.keyboard.press(side === 'left' ? 'ArrowLeft' : 'ArrowRight');
      await expect(panel).toHaveAttribute('data-dashboard-panel', side);
      await expect
        .poll(async () =>
          overlaps(
            (await page.locator('[data-docked-keyboard] > div').boundingBox()) as Box,
            (await panel.boundingBox()) as Box,
          ),
        )
        .toBe(false);
    }
  });
});
