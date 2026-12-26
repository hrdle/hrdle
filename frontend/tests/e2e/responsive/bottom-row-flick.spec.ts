import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** The bottom row of Hrdle's keyboard: a flick down from the lower part of a key has little glass left. */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
/** In the chat and over a pane a phone's keyboard has buttons under it, so its last row is not at the screen's edge. */
const field = (page: Page) => page.getByTestId('place-field').filter({ visible: true });

type End = 'touchEnd' | 'touchCancel';

/** A finger from a part of a key, near its lower edge by default, by (dx, dy). */
async function drag(page: Page, face: string, dx: number, dy: number, end: End = 'touchEnd', from: 'top' | 'middle' | 'lower' = 'lower') {
  const key = kb(page).locator('button').filter({ hasText: new RegExp(`^${face.replace(/[.?]/g, '\\$&')}`) }).first();
  const box = await key.boundingBox();
  if (!box) throw new Error(`${face} is not on screen`);
  const x = box.x + box.width / 2;
  const y = box.y + { top: 6, middle: box.height / 2, lower: box.height - 8 }[from];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 4; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 4, y: y + (dy * i) / 4 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: end, touchPoints: [] });
  await cdp.detach();
}

/** Less than a flick takes anywhere else, more than a tap wanders. */
const SHORT = 14;

test.describe('a flick down from the bottom row', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page);
    await PLACES['a field'](page);
    await expect(kb(page)).toBeVisible();
  });

  test('types from the little room there is, kana and letters', async ({ page }) => {
    await drag(page, 'わ', 0, SHORT);
    await drag(page, '、', 0, SHORT);
    await expect(field(page)).toHaveValue('〜…');
    await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).click();
    await drag(page, "'", 0, SHORT);
    await drag(page, '.', 0, SHORT);
    await drag(page, 'a/A', 0, SHORT);
    await expect(field(page)).toHaveValue('〜…0-}');
  });

  test('is not made by a tap that wanders, nor by the same travel in the row above', async ({ page }) => {
    await drag(page, '、', 3, 10);
    await expect(field(page)).toHaveValue('、');
    await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).click();
    await drag(page, '.', -8, 10);
    await drag(page, 'pqrs', 0, SHORT);
    await expect(field(page)).toHaveValue('、.p');
  });

  test('from the top or the middle of a key it takes as much as in any row, and from the lower part less', async ({ page }) => {
    await drag(page, '、', 0, 12.5, 'touchEnd', 'top');
    await drag(page, '、', 0, 12.5, 'touchEnd', 'middle');
    await expect(field(page)).toHaveValue('、、');
    await drag(page, '、', 0, 12.5);
    await expect(field(page)).toHaveValue('、、…');
    await drag(page, '、', 0, 20, 'touchEnd', 'top');
    await drag(page, '、', 0, 20, 'touchEnd', 'middle');
    await expect(field(page)).toHaveValue('、、………');
  });

  test('types when the system takes the finger on its way down, and only then', async ({ page }) => {
    await drag(page, '、', 0, -60, 'touchCancel');
    await drag(page, '、', 40, 0, 'touchCancel');
    await drag(page, '、', 0, 4, 'touchCancel');
    await drag(page, 'わ', 0, -60, 'touchCancel');
    await expect(field(page)).toHaveValue('');
    await drag(page, 'わ', 0, SHORT, 'touchCancel');
    await drag(page, 'わ', 0, 22, 'touchCancel', 'middle');
    await expect(field(page)).toHaveValue('〜〜');
  });
});

/** From the last row's lower edge to the screen's, or to the edge of the slot the keyboard floats in. */
const under = (page: Page) =>
  kb(page).evaluate((el) => {
    const key = [...el.querySelectorAll('button')].filter((b) => /^(わ|w|'|OS)/.test(b.textContent ?? '')).at(-1) as Element;
    const slot = el.closest('[data-docked-keyboard]');
    const edge = slot ? (el.getBoundingClientRect().bottom - key.getBoundingClientRect().bottom) / (key.getBoundingClientRect().height / (key as HTMLElement).offsetHeight) : innerHeight - key.getBoundingClientRect().bottom;
    return { docked: !!slot, px: Math.round(edge) };
  });

const PLACES: Record<string, (page: Page) => Promise<void>> = {
  'the chat': async (page) => {
    await openChatView(page);
    await draft(page).tap();
  },
  // A tablet's is up as it was left, by the setting below; a phone's is asked for.
  'the terminal': async (page) => {
    if (test.info().project.name === 'responsive-mobile') await page.getByRole('button', { name: 'キーボードを表示' }).click();
  },
  'a field': async (page) => {
    await page.locator('[data-onboarding="session-list"]').first().click();
    await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
    await field(page).tap();
  },
};

test.describe('the space under the keys', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  for (const [place, open] of Object.entries(PLACES)) {
    // Under the chat's and a pane's are their own buttons, 44px and 4px off the edge.
    const px = place === 'a field' ? 20 : 48;
    test(`in ${place}: ${px}px on a phone, the gesture bar's space ${px === 20 ? 'not ' : ''}added to it, and none added where the keyboard floats`, async ({ page }) => {
      const phone = test.info().project.name === 'responsive-mobile';
      await page.addInitScript((up) => {
        localStorage.setItem('hrdle-language', 'ja');
        if (up) localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
      }, place === 'the terminal');
      await bootApp(page, { withAgentPane: place === 'the chat' });
      await open(page);
      await expect(kb(page)).toBeVisible();
      await expect.poll(() => under(page)).toEqual(phone ? { docked: false, px } : { docked: true, px: 8 });
      if (!phone) return;

      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34 } });
      await expect.poll(() => under(page)).toEqual({ docked: false, px: px === 20 ? 42 : px + 34 });
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 0 } });

      await page.setViewportSize({ width: 863, height: 360 });
      await expect.poll(() => under(page)).toEqual({ docked: true, px: 8 });
    });
  }
});
