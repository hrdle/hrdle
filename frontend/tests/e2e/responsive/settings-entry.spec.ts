import { expect, test } from '@playwright/test';
import { actionTestId } from '../../../src/actions/sessionActions';
import { bootApp } from './fixtures';

/**
 * Settings opens from the places a hand reaches for it, and from each one it
 * opens the same screen.
 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
});

test('the session list opens Settings', async ({ page }) => {
  await bootApp(page);
  await page.locator('[data-onboarding="session-list"]').click();
  await page.getByRole('button', { name: '設定' }).first().click();
  await expect(page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '設定' }) })).toBeVisible();
});

test('the header menu opens Settings on a tablet', async ({ page }) => {
  test.skip(test.info().project.name === 'responsive-mobile', 'A phone has no header; its pane menu is its own.');
  await bootApp(page, { withAgentPane: true });
  await page.getByTestId(actionTestId('block-menu')).first().click();
  await page.getByRole('button', { name: '設定', exact: true }).click();
  const settings = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '設定' }) });
  await expect(settings).toBeVisible();
  // The menu went with the tap; only Settings is open.
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
});
