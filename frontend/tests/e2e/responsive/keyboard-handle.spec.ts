import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/**
 * The docked keyboard moved by its handle without a finger: by keys, and by
 * what a screen reader does, which is to focus the button and click it. The
 * field typed into keeps its keyboard, and stays what is typed into.
 */

const slot = (page: Page) => page.locator('[data-docked-keyboard]');
const move = (page: Page) => page.locator('[data-keyboard-move]');
const key = (page: Page, label: RegExp) => page.locator('[data-soft-keyboard] button').filter({ hasText: label }).first();
const enter = (page: Page) => page.locator('[data-soft-keyboard]').getByRole('button', { name: /確定/ }).first();
const at = (page: Page, spot: string) => expect(slot(page)).toHaveAttribute('data-docked-keyboard', spot);
const press = (page: Page) =>
  move(page).evaluate((el: HTMLElement) => {
    el.focus();
    el.click();
  });

async function boot(page: Page, options: Parameters<typeof bootApp>[1], storage: Record<string, string> = {}) {
  // Docked on a phone only while it is held sideways.
  if (test.info().project.name === 'responsive-mobile') await page.setViewportSize({ width: 863, height: 393 });
  await page.addInitScript((entries) => {
    for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
  }, { 'hrdle-language': 'ja', 'hrdle-tablet-keyboard-spot': 'bottom-right', ...storage });
  await bootApp(page, options);
}

test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

/** Moved, still up, with the focus on the handle and nothing for the system's keyboard to come up for. */
async function movesByHandle(page: Page) {
  await press(page);
  await at(page, 'bottom-center');
  // Past the time a field that lost the focus takes to put its keyboard away.
  await page.waitForTimeout(700);
  await at(page, 'bottom-center');
  await expect(move(page)).toBeFocused();
  await expect(move(page)).toHaveAccessibleName('キーボードを左下に移す（今は下の中央）');
  await page.keyboard.press('ArrowUp');
  await at(page, 'top-center');
  await page.keyboard.press('ArrowRight');
  await at(page, 'top-right');
  await page.keyboard.press('ArrowRight');
  await at(page, 'top-right');
  await page.keyboard.press('Enter');
  await at(page, 'bottom-right');
  await page.keyboard.press('Space');
  await at(page, 'bottom-center');
  await expect(move(page)).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem('hrdle-tablet-keyboard-spot'))).toBe('bottom-center');
}

test("the panes' keyboard goes on typing into the pane", async ({ page }) => {
  const sent: string[] = [];
  const session = {
    id: 'demo', name: 'demo', instanceId: 'demo-1', state: 'idle', currentPath: '/home/dev/project', theme: 'default',
    createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z',
    blocks: [{ blockId: '%1', isActive: true, currentCommand: 'claude', currentPath: '/home/dev/project', agent: 'claude', agentSessionId: 'sess-1' }],
  };
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe') {
        ws.send(JSON.stringify({ type: 'subscribed', sessionId: 'demo' }));
        ws.send(JSON.stringify({
          type: 'layout', sessionId: 'demo', zoomedPaneId: null, coverApplied: true,
          layout: { type: 'leaf', x: 0, y: 0, width: 100, height: 30, blockId: 1 },
        }));
      } else if (msg.type === 'input') sent.push(Buffer.from(msg.data, 'base64').toString());
      else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
    });
  });
  await boot(page, { sessions: [session], ownsWebSocket: true }, { 'hrdle-floating-keyboard-visible': 'true' });
  // A phone starts with it put away.
  if (test.info().project.name === 'responsive-mobile') await page.getByRole('button', { name: 'キーボードを表示' }).first().click();
  await at(page, 'bottom-right');
  await movesByHandle(page);
  expect(sent).toEqual([]);
  await key(page, /^か/).tap();
  await enter(page).tap();
  await expect.poll(() => sent.join('')).toBe('か');
});

test("the chat's keeps the word being written, and goes when the focus leaves both", async ({ page }) => {
  await boot(page, { withAgentPane: true });
  await openChatView(page);
  const field = page.getByTestId('chat-composer').locator('textarea');
  await field.click();
  await at(page, 'bottom-right');
  await key(page, /^か/).tap();
  await movesByHandle(page);
  await expect(field).toHaveValue('');
  await expect(field).toHaveAttribute('inputmode', 'none');
  await enter(page).tap();
  await expect(field).toHaveValue('か');
  await expect(field).toBeFocused();
  await page.waitForTimeout(700);
  await expect(slot(page)).toHaveCount(1);
  await press(page);
  await move(page).evaluate((el: HTMLElement) => el.blur());
  await expect(slot(page)).toHaveCount(0);
});

test("a field's does too", async ({ page }) => {
  await boot(page, {});
  await page.evaluate(() => {
    const layer = document.createElement('div');
    layer.style.cssText = 'position:fixed;inset:0;z-index:70;padding:8px;background:rgba(0,0,0,.4)';
    layer.innerHTML = '<input id="plain" type="text">';
    document.body.append(layer);
  });
  const field = page.locator('#plain');
  await field.tap();
  await at(page, 'bottom-right');
  await key(page, /^か/).tap();
  await movesByHandle(page);
  await expect(field).toHaveAttribute('inputmode', 'none');
  await enter(page).tap();
  await expect(field).toHaveValue('か');
  await expect(field).toBeFocused();
  await press(page);
  await move(page).evaluate((el: HTMLElement) => el.blur());
  await expect(slot(page)).toHaveCount(0);
});

test("a finger's tap on the handle does not move it or take the focus", async ({ page }) => {
  await boot(page, { withAgentPane: true });
  await openChatView(page);
  const field = page.getByTestId('chat-composer').locator('textarea');
  await field.click();
  await at(page, 'bottom-right');
  await move(page).tap();
  await move(page).click();
  await page.waitForTimeout(700);
  await at(page, 'bottom-right');
  await expect(field).toBeFocused();
});
