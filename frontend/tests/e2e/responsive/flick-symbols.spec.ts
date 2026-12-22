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

  test('a pop-up at the screen edge is moved in rather than cut off', async ({ page }) => {
    const size = page.viewportSize();
    for (const name of ['/', '大文字']) {
      await flick(page, kb(page).getByRole('button', { name, exact: true }), 'down', async () => {
        const slots = page.getByTestId('flick-pop').locator('span');
        await expect(slots).toHaveCount(5);
        for (const slot of await slots.all()) {
          const box = await slot.boundingBox();
          expect(box?.x).toBeGreaterThanOrEqual(0);
          expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(size?.height ?? 0);
        }
      });
    }
  });
});
