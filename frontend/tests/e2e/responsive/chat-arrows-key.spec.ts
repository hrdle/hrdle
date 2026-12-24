import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** The arrows key under the chat's composer: the caret, and the choice in the `/` palette. */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const caret = (page: Page) => draft(page).evaluate((el) => (el as HTMLTextAreaElement).selectionStart);

async function flick(page: Page, dx: number, dy: number, held?: () => Promise<void>) {
  const box = await kb(page).getByRole('button', { name: '矢印（動かす向きにフリック）', exact: true }).boundingBox();
  if (!box) throw new Error('no arrows key');
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await held?.();
  await page.mouse.up();
}

test.describe('the arrows key in the chat', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page, { withAgentPane: true });
    await openChatView(page);
    await draft(page).click();
    await expect(kb(page)).toBeVisible();
  });

  test('moves the caret by one a flick, and on while held', async ({ page }) => {
    await draft(page).fill('a'.repeat(60));
    await flick(page, -30, 0);
    await expect.poll(() => caret(page)).toBe(59);
    await flick(page, 0, 0);
    expect(await caret(page)).toBe(59);
    let held = 0;
    await flick(page, -30, 0, async () => {
      await expect.poll(() => caret(page)).toBeLessThanOrEqual(55);
      held = await caret(page);
    });
    await page.waitForTimeout(300);
    const at = await caret(page);
    // One more may have gone out before the finger lifted.
    expect(held - at).toBeLessThanOrEqual(1);
    await flick(page, 30, 0);
    await expect.poll(() => caret(page)).toBe(at + 1);
  });

  test('its guide stands above the composer, and is seen through', async ({ page }) => {
    await draft(page).fill('abc');
    const guide = page.getByTestId('flick-pop');
    await flick(page, -30, 0, async () => {
      const [at, composer] = [await guide.boundingBox(), await page.getByTestId('chat-composer').boundingBox()];
      if (!at || !composer) throw new Error('no guide');
      expect(at.y + at.height).toBeLessThanOrEqual(composer.y);
      expect(composer.y - at.y - at.height).toBeLessThan(10);
      await expect(guide).toHaveCSS('background-color', /0\.45\)$/);
    });
    await expect(guide).toHaveCount(0);
  });

  test('goes through the palette one by one', async ({ page }) => {
    await kb(page).getByRole('button', { name: '/', exact: true }).click();
    const entries = page.locator('[data-palette-entry], [role="option"]');
    await expect(entries.first()).toBeVisible();
    const chosen = () => entries.evaluateAll((els) => els.findIndex((el) => el.getAttribute('aria-selected') === 'true'));
    expect(await chosen()).toBe(0);
    await flick(page, 0, 30);
    await expect.poll(chosen).toBe(1);
    await flick(page, 0, 30);
    await expect.poll(chosen).toBe(2);
    await flick(page, 0, -30);
    await expect.poll(chosen).toBe(1);
  });
});
