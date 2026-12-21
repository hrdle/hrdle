import { type Page, expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * The terminal's keyboard, on the phone and the tablet, types straight into the
 * pane: no field to type into first, the word being composed drawn at the
 * pane's cursor, and Ctrl held on the keyboard itself.
 */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const key = (page: Page, label: string) =>
  kb(page).locator('button').filter({ hasText: new RegExp(`^${label}$`) }).first();

test.describe('typing into the pane', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }, info) => {
    await page.addInitScript(() => {
      localStorage.setItem('hrdle-language', 'ja');
      // The tablet's keyboard is up as it was left; the phone's is asked for.
      localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
    });
    await bootApp(page);
    if (info.project.name === 'responsive-mobile') {
      await page.getByRole('button', { name: 'キーボードを表示' }).click();
    }
    await expect(kb(page)).toBeVisible();
  });

  test('there is no field between the keyboard and the pane', async ({ page }) => {
    await expect(page.locator('[data-onboarding="keyboard"] textarea, [data-docked-keyboard] textarea')).toHaveCount(0);
  });

  test('the word being composed is shown over the pane, and goes once committed', async ({ page }) => {
    await key(page, 'か').click();
    await key(page, 'な').click();
    await expect(page.getByTestId('preedit')).toHaveText('かな');
    await kb(page).getByRole('button', { name: /確定|改行|Enter/ }).first().click();
    await expect(page.getByTestId('preedit')).toHaveCount(0);
  });

  test('Ctrl is held for the next letter, then lets go', async ({ page }) => {
    const ctrl = kb(page).getByRole('button', { name: 'Ctrl', exact: true }).first();
    await ctrl.click();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'true');
    // Held, the keyboard shows letters whatever mode it was in.
    const letters = kb(page).locator('button').filter({ hasText: /^abc/ }).first();
    await expect(letters).toBeVisible();
    await letters.click();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'false');
    await expect(key(page, 'か')).toBeVisible();
    await expect(page.getByTestId('preedit')).toHaveCount(0);
  });
  test('the OS key hands the pane to the system keyboard, and back', async ({ page }) => {
    const field = page.locator('.xterm-helper-textarea').first();
    await kb(page).getByRole('button', { name: 'OS のキーボード' }).click();
    await expect(kb(page)).toHaveCount(0);
    await expect(field).toBeFocused();
    expect(await field.getAttribute('inputmode')).toBeNull();
    await page.getByRole('button', { name: 'Hrdle のキーボードに戻す' }).click();
    await expect(kb(page)).toBeVisible();
    expect(await field.getAttribute('inputmode')).toBe('none');
  });
  test('a key Ctrl does not apply to lets it go, and an arrow takes it', async ({ page }) => {
    const ctrl = kb(page).getByRole('button', { name: 'Ctrl', exact: true }).first();
    await ctrl.click();
    await kb(page).getByRole('button', { name: '←', exact: true }).click();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'false');
    await ctrl.click();
    await kb(page).getByRole('button', { name: 'Esc', exact: true }).click();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'false');
  });

  test('paste stays offered once something has been typed', async ({ page }) => {
    const paste = kb(page).getByRole('button', { name: '貼り付け', exact: true });
    await expect(paste).toBeVisible();
    await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).click();
    await kb(page).locator('button').filter({ hasText: /^abc2/ }).click();
    await expect(paste).toBeVisible();
  });
});

test.describe('a phone held sideways', () => {
  test.skip(() => test.info().project.name !== 'responsive-mobile', 'phones only');

  const PORTRAIT = { width: 393, height: 727 };
  const LANDSCAPE = { width: 802, height: 340 };
  const slot = (page: Page) => page.locator('[data-docked-keyboard]');
  const show = (page: Page) => page.getByRole('button', { name: 'キーボードを表示' });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('hrdle-language', 'ja');
      localStorage.setItem('hrdle-tablet-keyboard-size', 'large');
    });
  });

  test('its keyboard is placed as the tablet is, clear of the header at any size', async ({ page }) => {
    await page.setViewportSize(LANDSCAPE);
    await bootApp(page);
    await expect(slot(page)).toHaveCount(0);
    await show(page).click();
    await expect(slot(page)).toHaveAttribute('data-docked-keyboard', 'bottom-right');
    await expect(show(page)).toHaveCount(0);
    await expect
      .poll(async () => (await slot(page).boundingBox())?.y ?? 0)
      .toBeGreaterThanOrEqual(51);
    const box = await slot(page).boundingBox();
    expect(Math.round((box?.x ?? 0) + (box?.width ?? 0))).toBe(LANDSCAPE.width);
    await key(page, 'か').click();
    await expect(page.getByTestId('preedit')).toHaveText('か');
  });

  test('turning it moves an open keyboard between the two places', async ({ page }) => {
    await page.setViewportSize(PORTRAIT);
    await bootApp(page);
    await show(page).click();
    await expect(kb(page)).toBeVisible();
    await expect(slot(page)).toHaveCount(0);
    await page.setViewportSize(LANDSCAPE);
    await expect(slot(page)).toBeVisible();
    await expect(kb(page)).toHaveCount(1);
    await page.setViewportSize(PORTRAIT);
    await expect(slot(page)).toHaveCount(0);
    await expect(kb(page)).toBeVisible();
  });
});
