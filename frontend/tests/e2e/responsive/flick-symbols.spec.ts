import { type Locator, type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** The symbols a shell needs are flicks of the letters' keyboard, and each one's pop-up is whole on screen. */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');

const TRAVEL = { left: [-40, 0], up: [0, -40], right: [40, 0], down: [0, 40] } as const;
type Direction = keyof typeof TRAVEL;

async function flick(page: Page, key: Locator, direction: Direction, held?: () => Promise<void>) {
  const box = await key.boundingBox();
  if (!box) throw new Error('the key is not on screen');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + TRAVEL[direction][0], y + TRAVEL[direction][1], { steps: 4 });
  await held?.();
  await page.mouse.up();
}

test.describe('symbols by flick', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page, { withAgentPane: true });
    await openChatView(page);
    await draft(page).click();
    await expect(kb(page)).toBeVisible();
    await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).click();
  });

  test('the letters, the case key and the two edge keys type them', async ({ page }) => {
    const letters = (face: string) => kb(page).locator('button').filter({ hasText: new RegExp(`^${face}`) }).first();
    const named = (name: string) => kb(page).getByRole('button', { name, exact: true });
    for (const face of ['abc', 'def', 'ghi', 'jkl', 'mno', 'tuv']) await flick(page, letters(face), 'right');
    for (const key of [named('大文字'), named('/'), named('-')]) {
      for (const direction of ['left', 'up', 'right', 'down'] as const) await flick(page, key, direction);
    }
    await expect(draft(page)).toHaveValue(':;$<>^[{]}\\|~`+=*%');
    await named('大文字').click();
    await letters('ABC').click();
    await expect(draft(page)).toHaveValue(/%A$/);
  });

  test('a pressed key shows its characters above the finger, whole on the screen', async ({ page }) => {
    const size = page.viewportSize();
    const guide = page.getByTestId('flick-pop');
    for (const name of ['/', '大文字']) {
      const key = kb(page).getByRole('button', { name, exact: true });
      const box = await key.boundingBox();
      if (!box) throw new Error(`${name} is not on screen`);
      const cdp = await page.context().newCDPSession(page);
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
      await expect(guide.locator('span')).toHaveCount(5);
      const shown = await guide.boundingBox();
      expect(shown?.x).toBeGreaterThanOrEqual(0);
      expect(shown?.y).toBeGreaterThanOrEqual(0);
      expect((shown?.x ?? 0) + (shown?.width ?? 0)).toBeLessThanOrEqual(size?.width ?? 0);
      expect((shown?.y ?? 0) + (shown?.height ?? 0)).toBeLessThanOrEqual(box.y);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x - 30, y: at.y }] });
      await expect(guide.locator('[data-on]')).toHaveText(name === '/' ? '\\' : '[');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(guide).toHaveCount(0);
    }
  });

  test.describe('with two fingers down', () => {
    // The protocol's touches cannot lift one finger of two, so the events are the page's own.
    const finger = (page: Page, face: string, pointerId: number) => {
      const key = kb(page).locator('button').filter({ hasText: new RegExp(`^${face}`) }).first();
      const send = async (type: string, clientX = 0) => {
        const init = { pointerId, pointerType: 'touch', bubbles: true, cancelable: true, clientX, clientY: 0 };
        await key.dispatchEvent(type, init);
      };
      return { down: () => send('pointerdown'), left: () => send('pointermove', -30), up: () => send('pointerup', -30), cancel: () => send('pointercancel') };
    };

    test('the guide is the later key\'s, whatever the first finger does', async ({ page }) => {
      const guide = page.getByTestId('flick-pop');
      const [first, second] = [finger(page, 'abc', 11), finger(page, 'jkl', 12)];
      await first.down();
      await expect(guide).toContainText('a');
      await second.down();
      await expect(guide).toContainText('j');
      await first.left();
      await page.waitForTimeout(100);
      await expect(guide).toContainText('j');
      await first.up();
      await expect(draft(page)).toHaveValue('b');
      await expect(guide).toContainText('j');
      await second.cancel();
      await expect(guide).toHaveCount(0);
      await expect(draft(page)).toHaveValue('b');
    });

    test('a guide follows the letters changing under it', async ({ page }) => {
      const guide = page.getByTestId('flick-pop');
      const held = finger(page, 'abc', 11);
      await held.down();
      await expect(guide).toContainText('a');
      const mode = kb(page).getByRole('button', { name: 'かなと英字の切り替え' });
      const other = { pointerId: 12, pointerType: 'touch', bubbles: true, cancelable: true };
      await mode.dispatchEvent('pointerdown', other);
      await mode.dispatchEvent('pointerup', other);
      await expect(guide).toHaveText('かきくけこ');
    });
  });
});
