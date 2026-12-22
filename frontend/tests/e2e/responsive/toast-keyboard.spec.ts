import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** A toast never stands on Hrdle's keyboard: the keys under it could not be pressed while it is up. */

const SPOTS = ['bottom-left', 'bottom-center', 'bottom-right', 'top-left', 'top-center', 'top-right'];

/** Both kinds of toast, from the modules the app itself loaded. */
async function toasts(page: Page) {
  await page.evaluate(async () => {
    const module = (path: string) =>
      performance.getEntriesByType('resource').map((e) => e.name).find((name) => name.includes(path)) ?? path;
    const { showToast } = await import(/* @vite-ignore */ module('/src/utils/toast.ts'));
    showToast({ text: 'A note that something did not work, and what happens next.', error: true, ms: 60_000 });
    const moves = await import(/* @vite-ignore */ module('/src/services/block-moves.ts'));
    moves.showMoveNotice('A move');
    // Taken before it is drawn as one that can be undone, which stays up and is the larger of the two.
    moves.getMoveUi().toast.record = { expiresAt: Date.now() + 60_000 };
  });
  await expect(page.locator('[data-toaster] [role]')).toBeVisible();
  await expect(page.getByTestId('move-undo')).toBeVisible();
}

const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).boundingBox();
  if (!b) throw new Error(`${selector} is not on screen`);
  return b;
};

async function expectClear(page: Page, keyboard: string, name = '') {
  for (const toast of ['[data-toaster]', '[data-testid="move-toast"]']) {
    await expect
      .poll(
        async () => {
          const [t, k] = [await box(page, toast), await box(page, keyboard)];
          return t.x + t.width <= k.x + 1 || k.x + k.width <= t.x + 1 || t.y + t.height <= k.y + 1 || k.y + k.height <= t.y + 1;
        },
        { message: `${toast} clear of the keyboard ${name}` },
      )
      .toBe(true);
    const t = await box(page, toast);
    const size = page.viewportSize();
    expect(t.x).toBeGreaterThanOrEqual(0);
    expect(t.y).toBeGreaterThanOrEqual(0);
    expect(t.x + t.width).toBeLessThanOrEqual(size?.width ?? 0);
    expect(t.y + t.height).toBeLessThanOrEqual(size?.height ?? 0);
  }
}

async function docked(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
  });
  await bootApp(page, { withAgentPane: true });
}

async function everySpot(page: Page) {
  for (const spot of SPOTS) {
    await page.evaluate(async (name) => {
      const path = '/src/keyboard/placement.ts';
      const loaded = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(path)) ?? path;
      const { setKeyboardSpot } = await import(/* @vite-ignore */ loaded);
      const [edge, align] = name.split('-');
      setKeyboardSpot({ edge, align });
    }, spot);
    await expect(page.locator(`[data-docked-keyboard="${spot}"]`)).toBeVisible();
    await expectClear(page, '[data-docked-keyboard]', spot);
  }
}

test('on a tablet, wherever the keyboard is put', async ({ page }, info) => {
  test.skip(info.project.name !== 'responsive-tablet', "the tablet's keyboard");
  await docked(page);
  await expect(page.locator('[data-docked-keyboard]')).toBeVisible();
  await toasts(page);
  await everySpot(page);
});

test('on a phone, above the keyboard and back down once it is closed', async ({ page }, info) => {
  test.skip(info.project.name !== 'responsive-mobile', "the phone's keyboard");
  await docked(page);
  await toasts(page);
  const closed = await box(page, '[data-toaster]');
  await page.getByRole('button', { name: /キーボード/ }).last().click();
  await expect(page.locator('[data-soft-keyboard]')).toBeVisible();
  await expectClear(page, '[data-soft-keyboard]');
  await page.getByRole('button', { name: /キーボード/ }).last().click();
  await expect(page.locator('[data-soft-keyboard]')).toHaveCount(0);
  expect(await box(page, '[data-toaster]')).toEqual(closed);
});

test('on a phone held sideways, wherever the keyboard is put', async ({ page }, info) => {
  test.skip(info.project.name !== 'responsive-mobile', "the phone's keyboard");
  await page.setViewportSize({ width: 851, height: 393 });
  await docked(page);
  await toasts(page);
  await page.getByRole('button', { name: /キーボード/ }).last().click();
  await expect(page.locator('[data-docked-keyboard]')).toBeVisible();
  await everySpot(page);
});

test("in the chat, with the keyboard of its field", async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  await docked(page);
  await openChatView(page);
  await page.getByTestId('chat-composer').locator('textarea').click();
  await expect(page.locator('[data-soft-keyboard]')).toBeVisible();
  await toasts(page);
  await expectClear(page, '[data-soft-keyboard]');
});
