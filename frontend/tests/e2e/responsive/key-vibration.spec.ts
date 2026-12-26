import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** The keys shake the device, until a setting turns it off. */

async function shakes(page: Page, stored?: string) {
  await page.addInitScript((value) => {
    localStorage.setItem('hrdle-language', 'ja');
    if (value !== undefined) localStorage.setItem('hrdle-keyboard-vibration', value);
    Object.assign(window, { shakes: 0 });
    Object.defineProperty(navigator, 'vibrate', { value: () => { (window as unknown as { shakes: number }).shakes++; return true; } });
  }, stored);
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await page.getByTestId('chat-composer').locator('textarea').click();
  await page.locator('[data-soft-keyboard]').getByRole('button', { name: 'か', exact: true }).tap();
  await expect(page.locator('[data-composing-text]')).toContainText('か');
  return page.evaluate(() => (window as unknown as { shakes: number }).shakes);
}

test.describe('the vibration of the keys', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');
  test('is there from the start', async ({ page }) => {
    expect(await shakes(page)).toBeGreaterThan(0);
  });
  test('is gone once turned off', async ({ page }) => {
    expect(await shakes(page, 'false')).toBe(0);
  });
});
