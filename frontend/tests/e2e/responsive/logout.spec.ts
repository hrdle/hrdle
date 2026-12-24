import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/** Logging this device out, from Settings. */

/** Asked again until it is open: a page just loaded is not listening yet. */
const openMaintenance = (page: Page) =>
  expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('hrdle-open-settings', { detail: { page: 'maintenance' } })));
    await expect(page.getByRole('button', { name: 'Clear…' })).toBeVisible({ timeout: 1000 });
  }).toPass();
const ask = (page: Page) => page.getByRole('button', { name: 'Log out…' });
const password = (page: Page) => page.getByLabel('Password');

/** Logged in to a server with a password, holding what a person leaves behind. */
async function loggedIn(page: Page) {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page);
  await page.route('**/api/auth/required', (route) => route.fulfill({ json: { required: true } }));
  await page.route(/\/api\/sessions(\?|$)/, (route) =>
    route.request().headers().authorization ? route.fallback() : route.fulfill({ status: 401, json: { error: 'Authentication required' } }),
  );
  await page.evaluate(() => {
    localStorage.setItem('hrdle-token', 't');
    localStorage.setItem('hrdle-theme', 'day');
    localStorage.setItem('hrdle-input-history', '["what I typed"]');
    localStorage.setItem('hrdle-file-recent-dirs', '["/home/dev/secret"]');
  });
  await page.reload();
  await openMaintenance(page);
}

const stored = (page: Page) =>
  page.evaluate(() => ['token', 'theme', 'input-history', 'file-recent-dirs', 'open-sessions'].map((k) => localStorage.getItem(`hrdle-${k}`)));

test('a server without a password has nothing to log out of', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page);
  await openMaintenance(page);
  await expect(ask(page)).toHaveCount(0);
});

for (const [how, answers] of [['the server answers', true], ['the server cannot be reached', false]] as const)
  test(`asks, then goes back to the password with only the settings left, when ${how}`, async ({ page }) => {
    await loggedIn(page);
    let told = 0;
    await page.route('**/api/auth/logout', (route) => {
      told++;
      return answers ? route.fulfill({ json: { success: true } }) : route.abort();
    });

    await ask(page).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(told).toBe(0);
    expect((await stored(page))[0]).toBe('t');

    await ask(page).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Log out' }).click();
    await expect(password(page)).toBeVisible();
    expect(told).toBe(1);
    expect(await stored(page)).toEqual([null, 'day', null, null, null]);
  });

test('an editor that asks before a reload does not hold a logout up', async ({ page }) => {
  await loggedIn(page);
  await page.evaluate(async (module) => (await import(module)).askBeforeLeaving(() => true), '/src/utils/leave-page.ts');
  let asked = 0;
  page.on('dialog', (d) => {
    asked++;
    void d.dismiss();
  });
  await ask(page).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Log out' }).click();
  await expect(password(page)).toBeVisible();
  expect(asked).toBe(0);
});

test('another tab goes back to the password too', async ({ page, context }) => {
  await loggedIn(page);
  const other = await context.newPage();
  await loggedIn(other);
  await ask(page).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Log out' }).click();
  await expect(password(other)).toBeVisible();
  await expect(password(page)).toBeVisible();
});

test('a server that comes back after the page asks for its password', async ({ page }) => {
  await loggedIn(page);
  await page.evaluate(() => localStorage.removeItem('hrdle-token'));
  let down = true;
  await page.route('**/api/**', (route) => (down ? route.abort() : route.fallback()));
  await page.reload();
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  down = false;
  await expect(password(page)).toBeVisible({ timeout: 15_000 });
});

for (const [what, answer] of [
  ['an error', { status: 503, body: 'Service Unavailable' }],
  ['something else', { json: {} }],
] as const)
  test(`a server that answers with ${what} is asked again whether it has a password`, async ({ page }) => {
    await loggedIn(page);
    await page.evaluate(() => localStorage.removeItem('hrdle-token'));
    let asked = 0;
    await page.route('**/api/auth/required', (route) => (++asked < 3 ? route.fulfill(answer) : route.fulfill({ json: { required: true } })));
    await page.reload();
    await expect.poll(() => asked, { timeout: 15_000 }).toBe(2);
    await expect(page.getByRole('status')).toBeVisible();
    await expect(password(page)).toBeVisible({ timeout: 15_000 });
  });

test('a login that could not be checked is kept, here and in the other tabs', async ({ page, context }) => {
  await loggedIn(page);
  const other = await context.newPage();
  await loggedIn(other);
  let status = 503;
  await other.route('**/api/auth/me', (route) => route.fulfill({ status, json: {} }));
  await other.reload();
  await expect(other.getByRole('status')).toBeVisible();
  status = 401;
  await expect(password(other)).toBeVisible({ timeout: 15_000 });
  await expect(ask(page)).toBeVisible();
  expect((await stored(page)).slice(0, 4)).toEqual(['t', 'day', '["what I typed"]', '["/home/dev/secret"]']);
});
