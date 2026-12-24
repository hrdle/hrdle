import { expect, test } from '@playwright/test';
import { actionTestId } from '../../../src/actions/sessionActions';
import { bootApp, pressInListHeader } from './fixtures';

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
  await pressInListHeader(page, '設定');
  await expect(page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '設定' }) })).toBeVisible();
});

test("the header's block menu opens Settings", async ({ page }) => {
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

test('the Servers line counts this server on both sides', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-mobile', 'only the phone lists the pages with their values');
  await bootApp(page, { sessions: [], peerSessions: [] });
  await page.locator('[data-onboarding="session-list"]').click();
  await pressInListHeader(page, '設定');
  await expect(page.getByText('2 台 · 2 台とつながっています')).toBeVisible();
});
