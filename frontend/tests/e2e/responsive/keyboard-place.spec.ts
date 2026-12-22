import { expect, test, type Page } from '@playwright/test';
import { coverFit } from '../../../../shared/pane-cover';
import type { PaneCover } from '../../../../shared/types';
import { bootApp } from './fixtures';

// The tablet's keyboard over the panes, against a socket that answers as the
// server does: each pane a resize's cover reaches is given the widest part of
// it the cover leaves (`coverFit`), and the layout says it applied the cover.

/** Two panes side by side in a window `cols` x `rows`, fitted round `cover`. */
function twoPanes(cols: number, rows: number, cover?: PaneCover) {
  const left = Math.round((cols - 1) / 2);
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

async function serve(page: Page, opts: { coverApplied: boolean }): Promise<PaneCover[]> {
  const covers: PaneCover[] = [];
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [SESSION] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    const layout = (cols: number, rows: number, cover?: PaneCover) =>
      ws.send(
        JSON.stringify({
          type: 'layout',
          sessionId: 'demo',
          layout: twoPanes(cols, rows, opts.coverApplied ? cover : undefined),
          zoomedPaneId: null,
          ...(opts.coverApplied ? { coverApplied: true } : {}),
        }),
      );
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe' && msg.sessionId === 'demo') {
        ws.send(JSON.stringify({ type: 'subscribed', sessionId: 'demo' }));
        layout(157, 39);
      } else if (msg.type === 'resize') {
        if (msg.cover) covers.push(msg.cover);
        layout(msg.cols, msg.rows, msg.cover);
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
      }
    });
  });
  return covers;
}

async function open(
  page: Page,
  opts: { coverApplied: boolean; spot?: string; size?: string },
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
    const covers = await open(page, { coverApplied: true });
    await page.getByTestId('action-dashboard').click();
    const panel = page.locator('[data-dashboard-panel]');
    await expect(panel).toHaveAttribute('data-dashboard-panel', 'right');
    const keyboard = page.locator('[data-docked-keyboard]');
    await expect.poll(async () => overlaps((await keyboard.boundingBox()) as Box, (await panel.boundingBox()) as Box)).toBe(true);
    await page.waitForTimeout(800);
    const over = covers.length;

    await page.locator('[data-dashboard-handle]').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(panel).toHaveAttribute('data-dashboard-panel', 'left');
    // The keyboard is still at the screen's right, now over the panes alone.
    await expect.poll(() => covers.length).toBeGreaterThan(over);
    const [before, after] = [covers[over - 1], covers[covers.length - 1]];
    expect(after.col1 - after.col0).toBeGreaterThan(before ? before.col1 - before.col0 : 0);
    const kb = (await keyboard.boundingBox()) as Box;
    expect(overlaps(kb, (await panel.boundingBox()) as Box)).toBe(false);
    await expect.poll(async () => (await screens(page)).some((s) => overlaps(s, kb))).toBe(false);
  });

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
    await expect.poll(async () => (await screens(page)).some((s) => overlaps(s, kb))).toBe(false);
    const [left] = await screens(page);
    expect(left.y + left.height).toBeLessThanOrEqual(kb.y + 1);
  });
});
