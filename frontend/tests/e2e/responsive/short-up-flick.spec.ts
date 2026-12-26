import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** A flick up that is short, or on its way back as the finger lifts, is still a flick. */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');

async function trace(page: Page, face: string, steps: [number, number][]) {
  const box = await kb(page).locator('button').filter({ hasText: new RegExp(`^${face}$`) }).first().boundingBox();
  if (!box) throw new Error(`${face} is not on screen`);
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (const [dx, dy] of steps) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test('types what was flicked to', async ({ page }) => {
  test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await page.getByTestId('chat-composer').locator('textarea').click();
  await expect(kb(page)).toBeVisible();
  await trace(page, 'さ', [[0, -7], [1, -14]]);
  await trace(page, 'さ', [[0, -15], [0, -28], [1, -12]]);
  // Wandered, and thought better of.
  await trace(page, 'さ', [[2, -9]]);
  await trace(page, 'さ', [[0, -28], [0, -3]]);
  await expect(page.locator('[data-composing-text]')).toContainText('すすささ');
});
