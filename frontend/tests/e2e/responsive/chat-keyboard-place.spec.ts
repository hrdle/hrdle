import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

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
    const keyboard = (await slot(page).boundingBox()) as Box;
    expect(overlaps((await composer(page).boundingBox()) as Box, keyboard)).toBe(false);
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
    const keyboard = (await slot(page).boundingBox()) as Box;
    expect(overlaps((await composer(page).boundingBox()) as Box, keyboard)).toBe(false);
    await expect(field(page)).toBeFocused();
    await expect(kb(page)).toHaveCount(1);
  });

  test('on a phone held upright it stays under the field', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-mobile', 'phones only');
    await open(page);
    await expect(slot(page)).toHaveCount(0);
    await expect(composer(page).locator('[data-soft-keyboard]')).toHaveCount(1);
  });
});
