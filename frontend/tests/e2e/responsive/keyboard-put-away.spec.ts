import { type Locator, type Page, expect, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView, showConversation } from './fixtures';

/**
 * One way to put Hrdle's keyboard away wherever it is up: a finger swiping the
 * screen. The band says so until it has been done a few times. A tablet's
 * terminal keeps its keyboard up while it is scrolled, and says its button.
 */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const hint = (page: Page) => page.locator('[data-put-away-hint]');
const key = (page: Page, label: string) =>
  kb(page).locator('button').filter({ hasText: new RegExp(`^${label}$`) }).first();
const composer = (page: Page) => page.getByTestId('chat-composer');
const field = (page: Page) => composer(page).locator('textarea');

/** A real finger, so the page scrolls (or not) as it does on a device. */
async function swipe(page: Page, on: Locator | { x: number; y: number }, dx: number, dy: number) {
  let from: { x: number; y: number };
  if ('x' in on) from = on;
  else {
    const b = await on.boundingBox();
    if (!b) throw new Error('nothing to swipe');
    from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined || y === undefined ? [] : [{ x, y }] });
  await send('touchStart', from.x, from.y);
  for (let i = 1; i <= 8; i++) await send('touchMove', from.x + (dx * i) / 8, from.y + (dy * i) / 8);
  // Lifted at rest: a fling would swallow the tap that follows it.
  await page.waitForTimeout(150);
  await send('touchMove', from.x + dx, from.y + dy);
  await send('touchEnd');
  await cdp.detach();
}

const turns = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? 'assistant' : 'user',
    timestamp: '2026-01-01T00:00:00.000Z',
    content: `turn ${i} ${'words '.repeat(30)}`,
  })) as ConversationMessage[];

test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
});

test.describe('in the chat', () => {
  test.beforeEach(async ({ page }) => {
    await bootApp(page, { withAgentPane: true });
    await openChatView(page);
    await showConversation(page, turns(30));
    await field(page).tap();
    await expect(kb(page)).toHaveCount(1);
  });

  /** A point in the conversation, clear of the keyboard wherever it sits. */
  const conversation = async (page: Page) => {
    const b = await composer(page).boundingBox();
    if (!b) throw new Error('no composer');
    return { x: b.x + 60, y: b.y - 120 };
  };

  test('a swipe over the conversation puts it away, and what was being written stays', async ({ page }) => {
    await expect(hint(page)).toHaveText('画面をなぞってしまう');
    await key(page, 'か').tap();
    await kb(page).getByRole('button', { name: /確定/ }).first().tap();
    await key(page, 'な').tap();
    await swipe(page, await conversation(page), 0, 80);
    await expect(kb(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue('かな');
    await field(page).tap();
    await expect(kb(page)).toHaveCount(1);
    await expect(field(page)).toHaveValue('かな');
  });

  test('a reply scrolling the conversation by itself leaves it up', async ({ page }) => {
    await showConversation(page, turns(40), 'conversation-update');
    await expect(page.getByText('turn 39', { exact: false })).toBeInViewport({ timeout: 10_000 });
    await page.waitForTimeout(500);
    await expect(kb(page)).toHaveCount(1);
    await expect(field(page)).toBeFocused();
  });

  test('a swipe in the field, along the band or sideways leaves it up', async ({ page }) => {
    await swipe(page, field(page), 0, -40);
    await swipe(page, hint(page), -80, 0);
    await swipe(page, hint(page), 0, -60);
    await swipe(page, await conversation(page), 120, 6);
    await page.waitForTimeout(500);
    await expect(kb(page)).toHaveCount(1);
    await expect(field(page)).toBeFocused();
  });

  test('a tap outside still puts it away, and the hint goes after three swipes', async ({ page }) => {
    const at = await conversation(page);
    await page.touchscreen.tap(at.x, at.y);
    await expect(kb(page)).toHaveCount(0);
    for (let i = 0; i < 3; i++) {
      await field(page).tap();
      await expect(hint(page)).toHaveCount(1);
      await swipe(page, await conversation(page), 0, 80);
      await expect(kb(page)).toHaveCount(0);
    }
    await field(page).tap();
    await expect(kb(page)).toHaveCount(1);
    await expect(hint(page)).toHaveCount(0);
  });

  test('candidates have the band to themselves', async ({ page }) => {
    await key(page, 'か').tap();
    await expect(hint(page)).toHaveCount(0);
    await kb(page).getByRole('button', { name: /確定/ }).first().tap();
    await expect(hint(page)).toHaveCount(1);
  });
});

test.describe('in a dialog', () => {
  test('a swipe over its list puts it away and scrolls, and the name stays', async ({ page }) => {
    await bootApp(page);
    await page.locator('[data-onboarding="session-list"]').first().click();
    await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
    const name = page.getByPlaceholder('空欄で自動生成').filter({ visible: true });
    await name.tap();
    await expect(hint(page)).toHaveText('画面をなぞってしまう');
    await key(page, 'か').tap();
    await swipe(page, page.getByRole('heading', { name: '新規セッション' }), 0, 60);
    await expect(kb(page)).toHaveCount(0);
    await expect(name).toHaveValue('か');
    await expect(name).toBeVisible();
  });
});

test.describe('in the terminal', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-floating-keyboard-visible', 'true'));
    await bootApp(page);
  });

  const terminal = (page: Page) => page.locator('.xterm').first();

  test('a phone puts it away by a swipe, and takes the word up again', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-mobile', 'phones only');
    await terminal(page).tap();
    await expect(hint(page)).toHaveText('画面をなぞってしまう');
    // Beside what the band scrolls, not over it.
    const band = await kb(page).locator('.overflow-x-auto').first().boundingBox();
    const at = await hint(page).boundingBox();
    expect(at && band && at.x >= band.x + band.width && at.x + at.width <= 393).toBe(true);
    await key(page, 'か').tap();
    await key(page, 'な').tap();
    await swipe(page, terminal(page), 0, 80);
    await expect(kb(page)).toHaveCount(0);
    await terminal(page).tap();
    await expect(page.getByTestId('preedit')).toHaveText('かな');
  });

  test('a tablet keeps it up through a swipe, and names its button', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-tablet', 'tablets only');
    await expect(hint(page)).toHaveText('でしまう');
    await swipe(page, { x: 200, y: 300 }, 0, 120);
    await page.waitForTimeout(500);
    await expect(kb(page)).toHaveCount(1);
    const control = page.getByTestId('action-keyboard');
    for (let i = 0; i < 3; i++) {
      await control.tap();
      await expect(kb(page)).toHaveCount(0);
      await control.tap();
      await expect(kb(page)).toHaveCount(1);
    }
    await expect(hint(page)).toHaveCount(0);
  });
});
