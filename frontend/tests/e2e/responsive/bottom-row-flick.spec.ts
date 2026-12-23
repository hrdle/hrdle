import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** The bottom row of Hrdle's keyboard: a flick down from the lower part of a key has little glass left. */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');

type End = 'touchEnd' | 'touchCancel';

/** A finger from near the lower edge of a key, by (dx, dy). */
async function drag(page: Page, face: string, dx: number, dy: number, end: End = 'touchEnd') {
  const key = kb(page).locator('button').filter({ hasText: new RegExp(`^${face.replace(/[.?]/g, '\\$&')}`) }).first();
  const box = await key.boundingBox();
  if (!box) throw new Error(`${face} is not on screen`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height - 8;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 4; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 4, y: y + (dy * i) / 4 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: end, touchPoints: [] });
  await cdp.detach();
}

/** What a finger from there can go on a phone, 8px of key and 8 of margin under it, less the edge itself. */
const SHORT = 14;

test.describe('a flick down from the bottom row', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page, { withAgentPane: true });
    await openChatView(page);
    await draft(page).click();
    await expect(kb(page)).toBeVisible();
  });

  test('types from the little room there is, kana and letters', async ({ page }) => {
    await drag(page, 'わ', 0, SHORT);
    await drag(page, '、', 0, SHORT);
    await expect(draft(page)).toHaveValue('〜…');
    await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).click();
    await drag(page, "'", 0, SHORT);
    await drag(page, '.', 0, SHORT);
    await drag(page, 'a/A', 0, SHORT);
    await expect(draft(page)).toHaveValue('〜…0-}');
  });

  test('is not made by a tap that wanders, nor by the same travel in the row above', async ({ page }) => {
    await drag(page, '、', 3, 10);
    await expect(draft(page)).toHaveValue('、');
    await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).click();
    await drag(page, '.', -8, 10);
    await drag(page, 'pqrs', 0, SHORT);
    await expect(draft(page)).toHaveValue('、.p');
  });

  test('types when the system takes the finger on its way down, and only then', async ({ page }) => {
    await drag(page, '、', 0, -60, 'touchCancel');
    await drag(page, '、', 40, 0, 'touchCancel');
    await drag(page, '、', 0, 4, 'touchCancel');
    await drag(page, 'わ', 0, -60, 'touchCancel');
    await expect(draft(page)).toHaveValue('');
    await drag(page, 'わ', 0, SHORT, 'touchCancel');
    await expect(draft(page)).toHaveValue('〜');
  });
});
