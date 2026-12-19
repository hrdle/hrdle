import { expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * A server that cannot be reached at startup is said so, with a way to try
 * again, rather than shown as a server with no sessions: from a phone the
 * two look the same, and only one of them is fixed by turning the VPN on.
 */
test('an unreachable server shows the error and Retry, and Retry fetches again', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  const network = { down: true };
  let sessionFetches = 0;
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/sessions') sessionFetches++;
  });

  await bootApp(page, { network });

  const error = page.getByText('Could not connect to server');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(error).toBeVisible();
  await expect(retry).toBeVisible();
  await expect(page.getByText('No sessions')).toHaveCount(0);
  // Not a screen that passes: still there once the fetch has long given up.
  await page.waitForTimeout(1500);
  await expect(error).toBeVisible();

  const before = sessionFetches;
  network.down = false;
  if (test.info().project.use.hasTouch) await retry.tap();
  else await retry.click();

  await expect.poll(() => sessionFetches).toBeGreaterThan(before);
  await expect(error).toHaveCount(0);
  await expect(retry).toHaveCount(0);
});
