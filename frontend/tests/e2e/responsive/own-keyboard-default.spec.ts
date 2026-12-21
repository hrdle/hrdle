import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/**
 * Hrdle's keyboard is the one a touch screen gets, with nothing to choose:
 * whatever an earlier version stored, a tap on a field raises it and keeps
 * the system's down. A screen without touch never shows it.
 */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');

async function boot(page: Page, stored: string | null) {
  await page.addInitScript((value) => {
    localStorage.setItem('hrdle-language', 'ja');
    // The choice an earlier version stored, which nothing reads any more.
    if (value) localStorage.setItem('hrdle-soft-keyboard', value);
  }, stored);
  await bootApp(page, { withAgentPane: true });
}

/** Counts requests for the page's kana-kanji engine. */
function countEngineFetches(page: Page): { count: number } {
  const seen = { count: 0 };
  page.on('request', (req) => {
    if (/\/api\/keyboard\/(engine\.wasm|model)/.test(req.url())) seen.count++;
  });
  return seen;
}

for (const stored of [null, 'system', 'own'] as const) {
  test(`the chat field raises Hrdle's keyboard on a touch screen (stored: ${stored})`, async ({ page }, info) => {
    const touch = info.project.name !== 'responsive-pc';
    await boot(page, stored);
    await openChatView(page);
    // A tap, not fill(): an empty fill presses Delete, which reads as a hardware keyboard.
    await draft(page).click();
    if (!touch) {
      await page.waitForTimeout(400);
      await expect(kb(page)).toHaveCount(0);
      expect(await draft(page).getAttribute('inputmode')).toBeNull();
      return;
    }
    await expect(kb(page)).toBeVisible();
    expect(await draft(page).getAttribute('inputmode')).toBe('none');
  });
}

test('the model is not fetched until a kana key is typed', async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  const engine = countEngineFetches(page);
  await boot(page, null);
  await openChatView(page);
  await draft(page).click();
  await expect(kb(page)).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(engine.count).toBe(0);

  await kb(page).getByRole('button', { name: 'か', exact: true }).first().click();
  await expect.poll(() => engine.count).toBeGreaterThan(0);
});
