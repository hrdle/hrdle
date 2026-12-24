import { type Page, expect, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView, showConversation } from './fixtures';

/**
 * The chat's keyboard goes where the terminal's does: over the panes on a
 * tablet and on a phone held sideways, under the field on a phone held
 * upright. The chat keeps clear of it.
 */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const slot = (page: Page) => page.locator('[data-docked-keyboard]');
const composer = (page: Page) => page.getByTestId('chat-composer');
const field = (page: Page) => composer(page).locator('textarea');

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x + a.width > b.x + 1 && a.x < b.x + b.width - 1 && a.y + a.height > b.y + 1 && a.y < b.y + b.height - 1;

/**
 * Whether the field is clear of the keyboard, once the browser has drawn. The
 * chat makes room between the keyboard's move and the drawing of it, and a read
 * in between sees them overlap, which is never on screen.
 */
async function fieldIsClear(page: Page) {
  await slot(page).evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        const seen = new IntersectionObserver(() => {
          seen.disconnect();
          resolve();
        });
        seen.observe(el);
      }),
  );
  const keyboard = (await slot(page).boundingBox()) as Box;
  return !overlaps((await composer(page).boundingBox()) as Box, keyboard);
}

async function open(page: Page) {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await field(page).click();
  await expect(kb(page)).toHaveCount(1);
}

test.describe("the chat's keyboard", () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test('sits where the terminal keyboard does, clear of the chat, and types into the field', async ({ page }, info) => {
    if (info.project.name === 'responsive-mobile') await page.setViewportSize({ width: 802, height: 340 });
    await open(page);
    await expect(slot(page).locator('[data-soft-keyboard]')).toHaveCount(1);
    expect(await fieldIsClear(page)).toBe(true);
    await kb(page).locator('button').filter({ hasText: /^か/ }).first().click();
    await kb(page).getByRole('button', { name: /確定/ }).first().click();
    await expect(field(page)).toHaveValue('か');
    await expect(field(page)).toBeFocused();
  });

  test('moving it leaves the field the focus', async ({ page }, info) => {
    if (info.project.name === 'responsive-mobile') await page.setViewportSize({ width: 802, height: 340 });
    await open(page);
    const handle = (await page.locator('[data-keyboard-handle]').boundingBox()) as Box;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(60, handle.y + handle.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(slot(page)).toHaveAttribute('data-docked-keyboard', /-left$/);
    expect(await fieldIsClear(page)).toBe(true);
    await expect(field(page)).toBeFocused();
    await expect(kb(page)).toHaveCount(1);
  });

  test('in the middle of a short screen it leaves the field and the conversation a side', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-mobile', 'phones only');
    await page.setViewportSize({ width: 863, height: 360 });
    await page.addInitScript(() => localStorage.setItem('hrdle-tablet-keyboard-spot', 'bottom-center'));
    await open(page);
    await expect(slot(page)).toHaveAttribute('data-docked-keyboard', 'bottom-center');
    expect(await fieldIsClear(page)).toBe(true);
    expect(((await composer(page).boundingBox()) as Box).height).toBeGreaterThanOrEqual(60);
    await expect(field(page)).toBeFocused();
  });

  test("the header's keyboard control says it is up, and puts it away and back", async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-tablet', 'the header control is the tablet\'s');
    await open(page);
    const control = page.getByTestId('action-keyboard');
    await expect(control).toHaveAttribute('aria-label', 'キーボードを隠す');
    await control.click();
    await expect(kb(page)).toHaveCount(0);
    await expect(control).toHaveAttribute('aria-label', 'キーボードを表示');
    await control.click();
    await expect(kb(page)).toHaveCount(1);
    await expect(field(page)).toBeFocused();
  });

  test('a reader at the end of the conversation stays there as the keyboard comes up', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-tablet', 'tablets only');
    await page.setViewportSize({ width: 800, height: 1280 });
    await page.addInitScript(() => localStorage.setItem('hrdle-tablet-keyboard-spot', 'top-center'));
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page, { withAgentPane: true });
    await openChatView(page);
    const messages = Array.from({ length: 30 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 ? 'assistant' : 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      content: `turn ${i} ${'words '.repeat(30)}`,
    })) as ConversationMessage[];
    await showConversation(page, messages);
    const last = page.getByText('turn 29', { exact: false });
    await expect(last).toBeInViewport();
    await field(page).click();
    await expect(kb(page)).toHaveCount(1);
    // Above the chat, so the chat loses its top: nothing else would move it.
    expect((await composer(page).boundingBox())?.width).toBe(800);
    // A loaded machine draws the list late; the end is still where it settles.
    await expect(last).toBeInViewport({ timeout: 10_000 });
  });

  test('turning the phone upright keeps the field the focus, and the keyboard goes under it', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-mobile', 'phones only');
    await page.setViewportSize({ width: 802, height: 340 });
    await open(page);
    await expect(slot(page).locator('[data-soft-keyboard]')).toHaveCount(1);
    await page.setViewportSize({ width: 393, height: 727 });
    await expect(slot(page)).toHaveCount(0);
    await expect(composer(page).locator('[data-soft-keyboard]')).toHaveCount(1);
    await expect(field(page)).toBeFocused();
  });

  test('on a phone held upright it stays under the field', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-mobile', 'phones only');
    await open(page);
    await expect(slot(page)).toHaveCount(0);
    await expect(composer(page).locator('[data-soft-keyboard]')).toHaveCount(1);
  });
});
