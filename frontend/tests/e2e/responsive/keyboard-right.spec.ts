import { expect, test, type Page } from '@playwright/test';
import { bootApp } from './fixtures';

// The tablet's keyboard set to the right, against a socket that answers as the
// server does: a resize's cover cuts the panes past its column that reach the
// bottom, and the layout says it applied it (`cutsApplied`).

interface Cover {
  col: number;
  rows: number;
}

/** Two panes side by side in a window `cols` x `rows`, cut by `cover`. */
function twoPanes(cols: number, rows: number, cover?: Cover) {
  const left = Math.round((cols - 1) / 2);
  const leaf = (blockId: number, x: number, width: number) => {
    const cut = cover && x + width > cover.col ? Math.min(cover.rows, rows - 1) : 0;
    return { type: 'leaf', x, y: 0, width, height: rows, blockId, ...(cut > 0 ? { cut } : {}) };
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

async function serve(page: Page, opts: { cutsApplied: boolean }): Promise<Cover[]> {
  const covers: Cover[] = [];
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [SESSION] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    const layout = (cols: number, rows: number, cover?: Cover) =>
      ws.send(
        JSON.stringify({
          type: 'layout',
          sessionId: 'demo',
          layout: twoPanes(cols, rows, opts.cutsApplied ? cover : undefined),
          zoomedPaneId: null,
          ...(opts.cutsApplied ? { cutsApplied: true } : {}),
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

async function open(page: Page, opts: { cutsApplied: boolean }): Promise<Cover[]> {
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-tablet-keyboard-placement', 'right');
    localStorage.setItem('hrdle-tablet-keyboard-mode', 'keyboard');
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
  });
  const covers = await serve(page, opts);
  await bootApp(page, { sessions: [SESSION], ownsWebSocket: true });
  await page.goto('/?workspace=demo');
  await page.locator('[data-block-id="%2"] .xterm-screen').waitFor();
  return covers;
}

test.describe('keyboard at the right', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1000, 'the tablet keyboard, landscape');

  test('only the pane under it is cut, and its last row stays above it', async ({ page }) => {
    const covers = await open(page, { cutsApplied: true });
    const keyboard = page.locator('[data-docked-keyboard="right"]');
    await expect(keyboard).toBeVisible();
    await expect.poll(() => covers.length).toBeGreaterThan(0);

    // Past the left pane's right edge and short of the right pane's.
    const cover = covers[covers.length - 1];
    expect(cover.col).toBeGreaterThanOrEqual(78);
    expect(cover.col).toBeLessThan(157);
    expect(cover.rows).toBeGreaterThan(0);

    const kbTop = (await keyboard.boundingBox())?.y ?? 0;
    await expect
      .poll(async () => {
        const box = await page.locator('[data-block-id="%2"] .xterm-screen').boundingBox();
        return box ? box.y + box.height : Number.POSITIVE_INFINITY;
      })
      .toBeLessThanOrEqual(kbTop + 1);
    // The left pane is beside the keyboard and reaches the bottom.
    const left = await page.locator('[data-block-id="%1"]').boundingBox();
    expect((left?.x ?? 0) + (left?.width ?? 0)).toBeLessThanOrEqual(((await keyboard.boundingBox())?.x ?? 0) + 1);
    expect((left?.y ?? 0) + (left?.height ?? 0)).toBeGreaterThan(kbTop);
  });

  test('a server that does not cut gets the keyboard at full width', async ({ page }) => {
    await open(page, { cutsApplied: false });
    await expect(page.locator('[data-docked-keyboard="full"]')).toBeVisible();
    await expect(page.locator('[data-docked-keyboard="right"]')).toHaveCount(0);
  });
});
