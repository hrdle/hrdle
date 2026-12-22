import { expect, test, type Page } from '@playwright/test';
import type { PaneCover } from '../../../../shared/types';
import { bootApp } from './fixtures';

// A window whose height moves by a row or a few, against a socket that takes
// a size as the server does: one a row off only once it has lasted.

const SESSION = {
  id: 'demo',
  name: 'demo',
  instanceId: 'demo-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastAccessedAt: '2026-01-01T00:00:00.000Z',
  state: 'idle',
  currentPath: '/home/dev/project',
  theme: 'default',
  blocks: [{ blockId: '%1', isActive: true, currentCommand: 'zsh', currentPath: '/home/dev/project' }],
};

async function open(page: Page) {
  const server = { cols: 0, rows: 0, layouts: 0, holdMs: 300 };
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [SESSION] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    let held: ReturnType<typeof setTimeout> | undefined;
    const take = (cols: number, rows: number) => {
      Object.assign(server, { cols, rows, layouts: server.layouts + 1 });
      const layout = { type: 'leaf', x: 0, y: 0, width: cols, height: rows, blockId: 1 };
      ws.send(JSON.stringify({ type: 'layout', sessionId: 'demo', layout, zoomedPaneId: null }));
    };
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data)) as { type: string; sessionId?: string; cols: number; rows: number; cover?: PaneCover; timestamp?: number };
      if (msg.type === 'subscribe' && msg.sessionId === 'demo') {
        ws.send(JSON.stringify({ type: 'subscribed', sessionId: 'demo' }));
        take(80, 24);
      } else if (msg.type === 'resize') {
        clearTimeout(held);
        if (msg.cols === server.cols && msg.rows === server.rows) return;
        if (msg.cols === server.cols && Math.abs(msg.rows - server.rows) === 1) held = setTimeout(() => take(msg.cols, msg.rows), server.holdMs);
        else take(msg.cols, msg.rows);
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
      }
    });
  });
  await bootApp(page, { sessions: [SESSION], ownsWebSocket: true });
  await page.goto('/?workspace=demo');
  await page.locator('.xterm-screen').first().waitFor();
  await still(page, server);
  return server;
}

/** Waits until no layout has come for longer than the client and the server wait between them. */
async function still(page: Page, server: { layouts: number }) {
  for (let seen = -1; seen !== server.layouts; ) {
    seen = server.layouts;
    await page.waitForTimeout(1300);
  }
}

test.beforeEach(({}, info) => {
  test.skip(!info.project.use.hasTouch, 'touch screens only');
});

test('a row lost and found again leaves the session as it was', async ({ page }) => {
  const server = await open(page);
  const { width, height } = page.viewportSize() as { width: number; height: number };
  // To where a pixel less is a row less.
  const cell = await page.evaluate(() => {
    const screen = document.querySelector('.xterm-screen') as HTMLElement;
    const term = (window as unknown as { __hrdle_term: { rows: number } }).__hrdle_term;
    return screen.getBoundingClientRect().height / term.rows;
  });
  const full = server.rows;
  let edge = height;
  for (let step = Math.ceil(cell); step >= 1; step = step === 1 ? 0 : Math.ceil(step / 2)) {
    await page.setViewportSize({ width, height: edge - step });
    await still(page, server);
    if (server.rows === full) edge -= step;
  }
  await page.setViewportSize({ width, height: edge });
  await still(page, server);
  expect(server.rows).toBe(full);
  const before = server.layouts;
  // Longer than a busy machine takes to go there and back.
  server.holdMs = 3000;
  for (let i = 0; i < 6; i++) {
    await page.setViewportSize({ width, height: edge - 2 });
    await page.waitForTimeout(120);
    await page.setViewportSize({ width, height: edge });
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(3500);
  expect({ rows: server.rows, layouts: server.layouts - before }).toEqual({ rows: full, layouts: 0 });
});

test('rows gained are given to the pane once they stay', async ({ page }) => {
  const server = await open(page);
  const { width, height } = page.viewportSize() as { width: number; height: number };
  const full = server.rows;
  await page.setViewportSize({ width, height: height - 40 });
  await still(page, server);
  expect(server.rows).toBeLessThan(full);
  const before = server.layouts;
  await page.setViewportSize({ width, height });
  await still(page, server);
  expect({ rows: server.rows, layouts: server.layouts - before }).toEqual({ rows: full, layouts: 1 });
});
