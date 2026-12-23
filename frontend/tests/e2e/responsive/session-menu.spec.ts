import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/** The session's menu: its fields with Hrdle's keyboard, and the question before deleting. */

const at = new Date().toISOString();
const SESSION = {
  id: 'session:00000000-0000-4000-8000-000000000001', name: 'budget', theme: 'amber', createdAt: at, lastAccessedAt: at,
  state: 'idle', agent: 'claude', currentPath: '/home/dev/budget',
};

async function openMenu(page: Page) {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { sessions: [SESSION] });
  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.getByText('budget', { exact: true }).last().click({ button: 'right' });
  const menu = page.getByRole('dialog', { name: 'budget' });
  await expect(menu).toBeVisible();
  return menu;
}

for (const side of [false, true]) {
  test(`a field stays clear of the keyboard, whose keys do not close the menu${side ? ', on a phone on its side' : ''}`, async ({ page }) => {
    const project = test.info().project.name;
    test.skip(project === 'responsive-pc' || (side && project !== 'responsive-mobile'), 'touch screens only');
    if (side) await page.setViewportSize({ width: 863, height: 360 });
    const menu = await openMenu(page);
    const keyboard = page.locator('[data-field-keyboard] [data-soft-keyboard]');
    for (const name of ['Session name', 'Voice vocabulary']) {
      const field = menu.getByLabel(name);
      await field.tap();
      await expect(keyboard).toHaveCount(1);
      const clear = async () => {
        const f = await field.boundingBox();
        const k = await keyboard.boundingBox();
        return !!f && !!k && (f.y + f.height <= k.y || f.x + f.width <= k.x);
      };
      await expect.poll(clear).toBe(true);
      await keyboard.locator('button').filter({ hasText: /^か/ }).first().tap();
      await keyboard.getByRole('button', { name: /確定|Enter|Confirm/ }).first().tap();
      await expect(field).toHaveValue(/か/);
      await expect(menu).toBeVisible();
    }
  });
}

test('deleting asks first, and Cancel or Escape goes back to the menu', async ({ page }) => {
  const menu = await openMenu(page);
  const ask = page.getByRole('alertdialog');
  await menu.getByRole('button', { name: 'Delete Session' }).click();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await menu.getByRole('button', { name: 'Delete Session' }).click();
  await expect(ask).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(menu).toBeVisible();
  const deleted = page.waitForRequest((r) => r.method() === 'DELETE');
  await menu.getByRole('button', { name: 'Delete Session' }).click();
  await ask.getByRole('button', { name: 'Delete' }).click();
  await deleted;
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
