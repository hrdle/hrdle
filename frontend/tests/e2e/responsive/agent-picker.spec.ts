import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * The new session's agent is chosen from a sheet drawn in the theme, not from
 * the system's own list, and a hand without a pointer can choose it too.
 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
});

async function openCreateSession(page: Page, options: { withAgentPane?: boolean } = {}) {
  await bootApp(page, options);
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
  // Read as the field's name and its value, as the select's label was.
  await expect(field).toHaveAccessibleName('Agent Claude');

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

test('a letter goes to the next row starting with it', async ({ page }) => {
  await openCreateSession(page);
  await page.getByTestId('agent-picker').click();
  const list = page.getByTestId('agent-picker-list');
  await page.keyboard.press('g');
  await expect(list.getByRole('button', { name: 'Grok' })).toBeFocused();
  await page.keyboard.press('o');
  await expect(list.getByRole('button', { name: 'OpenCode' })).toBeFocused();
});

test('on a short screen the list opens at the chosen row', async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 360 });
  await openCreateSession(page);
  const field = page.getByTestId('agent-picker');
  await field.click();
  const list = page.getByTestId('agent-picker-list');
  await list.getByRole('button').last().click();
  await field.click();
  const chosen = list.getByRole('button', { pressed: true });
  await expect(chosen).toBeFocused();
  await expect(chosen).toBeInViewport({ ratio: 1 });
});

test('the floating keyboard does not cover the rows', async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-mobile', 'the floating keyboard is the tablet layout');
  await page.setViewportSize({ width: 1080, height: 810 });
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
    localStorage.setItem('hrdle-tablet-keyboard-placement', 'floating');
  });
  await openCreateSession(page, { withAgentPane: true });
  await page.getByTestId('agent-picker').click();
  const covered = await page
    .getByTestId('agent-picker-list')
    .getByRole('button')
    .evaluateAll((rows) =>
      rows
        .filter((row) => {
          const r = row.getBoundingClientRect();
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !(top && row.contains(top));
        })
        .map((row) => row.textContent),
    );
  expect(covered).toEqual([]);
  // A row taken by tap still keeps the form open behind it.
  await page.getByTestId('agent-picker-list').getByRole('button', { name: 'Hermes' }).click();
  await expect(page.getByTestId('agent-picker')).toHaveText('Hermes');
});

test('a tap outside the sheet puts only the sheet away', async ({ page }) => {
  await openCreateSession(page);
  await page.getByTestId('agent-picker').click();
  await page.mouse.click(5, 5);
  await expect(page.getByTestId('agent-picker-list')).toHaveCount(0);
  await expect(page.getByTestId('agent-picker')).toBeVisible();
});
