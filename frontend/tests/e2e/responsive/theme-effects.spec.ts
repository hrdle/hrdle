import { expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * A theme's noise is texture over the whole screen. Nothing in it is a thin
 * line the height of the screen: held anywhere for a moment, one reads as a
 * fault in the layout under it.
 */
for (const theme of ['mono', 'phosphor']) {
  for (const noise of ['film', 'interference']) {
    test(`${theme} with ${noise} noise draws no line down the screen`, async ({ page }) => {
      await page.addInitScript(
        ([t, n]) => {
          localStorage.setItem('hrdle-theme', t);
          localStorage.setItem('hrdle-noise', n);
        },
        [theme, noise],
      );
      await bootApp(page);
      await expect(page.locator('.fx-noise')).toBeAttached();
      const lines = await page.evaluate(() =>
        [...document.querySelectorAll('.fx-noise *')].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.width < 4 && r.height > window.innerHeight / 2;
        }).length,
      );
      expect(lines).toBe(0);
    });
  }
}
