import { type Page, expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * The phone's terminal keyboard types straight into the pane: no field to
 * type into first, the word being composed drawn at the pane's cursor, and
 * Ctrl held on the keyboard itself.
 */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const key = (page: Page, label: string) =>
  kb(page).locator('button').filter({ hasText: new RegExp(`^${label}$`) }).first();

test.describe('typing into the pane', () => {
  test.skip(() => test.info().project.name !== 'responsive-mobile', 'the phone keyboard');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page);
    await page.getByRole('button', { name: 'キーボードを表示' }).click();
    await expect(kb(page)).toBeVisible();
  });

  test('there is no field between the keyboard and the pane', async ({ page }) => {
    await expect(page.locator('[data-onboarding="keyboard"] textarea')).toHaveCount(0);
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
