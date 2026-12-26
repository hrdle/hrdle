import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** Diagonal flicks on the kana keys, which a setting turns on. */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const guide = (page: Page) => page.getByTestId('flick-pop');

async function flick(page: Page, face: string, dx: number, dy: number, held?: () => Promise<void>) {
  const box = await kb(page).locator('button').filter({ hasText: new RegExp(`^${face}$`) }).first().boundingBox();
  if (!box) throw new Error(`${face} is not on screen`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 4; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 4, y: y + (dy * i) / 4 }] });
  }
  await held?.();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

const open = async (page: Page, on: boolean) => {
  await page.addInitScript((value) => {
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-keyboard-eight-way', value);
  }, String(on));
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await draft(page).click();
  await expect(kb(page)).toBeVisible();
};

test.describe('eight-way flicks', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test('type the marked kana, and the guide shows them', async ({ page }, info) => {
    await open(page, true);
    await flick(page, 'か', 30, 30, async () => {
      await expect(guide(page).locator('span')).toHaveCount(6);
      await expect(guide(page).locator('[data-on]')).toHaveText('が');
      await page.screenshot({ path: info.outputPath('ka.png') });
    });
    await flick(page, 'た', -30, 30, async () => {
      await expect(guide(page).locator('[data-on]')).toHaveText('っ');
      await page.screenshot({ path: info.outputPath('ta.png') });
    });
    await flick(page, 'は', 30, -30);
    await flick(page, 'や', -30, 30);
    // Short, it is one of the four.
    await flick(page, 'か', 17, 18);
    await expect(kb(page).locator('[data-candidate]').filter({ hasText: /^がっぱゃこ$/ })).toHaveCount(1);
  });

  test('are the four directions while the setting is off', async ({ page }) => {
    await open(page, false);
    await flick(page, 'か', 30, 30, async () => {
      await expect(guide(page).locator('span')).toHaveCount(5);
    });
    await flick(page, 'た', -30, 30);
    await expect(kb(page).locator('[data-candidate]').filter({ hasText: /^こと$/ })).toHaveCount(1);
  });
});
