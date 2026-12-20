import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * The new session's agent is chosen from a sheet drawn in the theme, not from
 * the system's own list, and a hand without a pointer can choose it too.
 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
});

async function openCreateSession(page: Page) {
  await bootApp(page);
  // After bootApp, so these answer before its catch-all.
  await page.route('**/api/agents/availability', (route) =>
    route.fulfill({ json: { agents: { codex: { installed: false } } } }),
  );
  await page.route('**/api/files/browse**', (route) =>
    route.fulfill({ json: { path: '/home/dev', files: [], parentPath: '/home' } }),
  );
  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.locator('[data-onboarding="new-session"]').click();
  await expect(page.getByTestId('agent-picker')).toBeVisible();
}

test('the agent is chosen from a sheet, not a native select', async ({ page }) => {
  await openCreateSession(page);
  await expect(page.locator('select')).toHaveCount(0);
  const field = page.getByTestId('agent-picker');
  await expect(field).toHaveText('Claude');

  await field.click();
  const list = page.getByTestId('agent-picker-list');
  await expect(list.getByRole('button')).toHaveCount(9);
  await expect(list.getByRole('button', { pressed: true })).toHaveText('Claude');
  // What the chosen server says it lacks is still said on the row.
  await list.getByRole('button', { name: /Codex/ }).click();

  await expect(list).toHaveCount(0);
  await expect(field).toContainText('Codex');
  await expect(page.getByTestId('agent-install-hint')).toBeVisible();
});

test('the agent can be chosen from the keyboard alone', async ({ page }) => {
  await openCreateSession(page);
  const field = page.getByTestId('agent-picker');
  await field.focus();
  await page.keyboard.press('Enter');
  const list = page.getByTestId('agent-picker-list');
  await expect(list.getByRole('button', { pressed: true })).toBeFocused();

  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(list).toHaveCount(0);
  await expect(page.getByTestId('plain-shell-hint')).toBeVisible();
  await expect(field).toBeFocused();

  // Escape puts the sheet away and leaves the choice and the form as they were.
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(page.getByTestId('agent-picker')).toBeVisible();
  await expect(page.getByTestId('plain-shell-hint')).toBeVisible();
});
