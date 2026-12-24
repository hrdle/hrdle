import { type CDPSession, expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * A press that began while a sheet was coming in does nothing: the row under
 * it was moving. The entrance is slowed here so that a press lands in it.
 */

test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

const at = new Date().toISOString();
const SESSION = {
  id: 'session:00000000-0000-4000-8000-000000000001', name: 'budget', createdAt: at, lastAccessedAt: at,
  state: 'idle', agent: 'claude', currentPath: '/home/dev/budget',
};
const menu = (page: Page) => page.getByRole('dialog', { name: 'budget' });
const ask = (page: Page) => page.getByRole('alertdialog');

async function openMenu(page: Page, slow = true) {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { sessions: [SESSION], sheetsMove: true });
  if (slow) await page.addStyleTag({ content: '.animate-sheet-in, .animate-modal-in { animation-duration: 1.2s; animation-timing-function: cubic-bezier(0, 1, 0, 1); }' });
  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.getByText('budget', { exact: true }).last().click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
}

const moving = (page: Page) => menu(page).evaluate((el) => el.getAnimations().some((a) => a.playState === 'running'));
const stopped = (page: Page) => menu(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

async function middleOf(page: Page, name: string) {
  const box = await menu(page).getByRole('button', { name }).boundingBox();
  if (!box) throw new Error(`${name} is not on screen`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

const down = (cdp: CDPSession, point: { x: number; y: number }) =>
  cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
const up = (cdp: CDPSession) => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

for (const where of ['a row of a moving sheet', 'the screen beside a moving sheet']) {
  test(`a tap on ${where} does nothing`, async ({ page }) => {
    await openMenu(page);
    await page.waitForTimeout(400);
    const point = where.startsWith('a row') ? await middleOf(page, 'Delete Session') : { x: 5, y: 5 };
    expect(await moving(page)).toBe(true);
    await page.touchscreen.tap(point.x, point.y);
    await stopped(page);
    await page.waitForTimeout(300);
    await expect(menu(page)).toBeVisible();
    await expect(ask(page)).toHaveCount(0);
  });
}

test('a finger put down while it moves and lifted once it has stopped does nothing, and the next tap works', async ({ page }) => {
  await openMenu(page);
  const cdp = await page.context().newCDPSession(page);
  // Late enough that the lift is still a tap to the browser, not a hold.
  const under = await menu(page).evaluate(async (el) => {
    const [entrance] = el.getAnimations();
    while (Number(entrance.currentTime) < 850) await new Promise(requestAnimationFrame);
    const box = [...el.querySelectorAll('button')].at(-1)?.getBoundingClientRect();
    return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
  });
  if (!under) throw new Error('no row');
  await down(cdp, under);
  expect(await moving(page)).toBe(true);
  await stopped(page);
  const row = await middleOf(page, 'Delete Session');
  await up(cdp);
  // Straight after, with the ignored press's own click still possible.
  await page.waitForTimeout(100);
  await expect(ask(page)).toHaveCount(0);
  await page.touchscreen.tap(row.x, row.y);
  await expect(ask(page)).toBeVisible();
});

test('the first tap after it has stopped works, on a row and beside the sheet', async ({ page }) => {
  await openMenu(page, false);
  await stopped(page);
  await page.touchscreen.tap(5, 5);
  await expect(menu(page)).toHaveCount(0);

  await page.getByText('budget', { exact: true }).last().click({ button: 'right' });
  await stopped(page);
  const row = await middleOf(page, 'Delete Session');
  await page.touchscreen.tap(row.x, row.y);
  await expect(ask(page)).toBeVisible();
});

test('keys and a click by code work while it moves', async ({ page }) => {
  await openMenu(page);
  await menu(page).getByRole('button', { name: 'Delete Session' }).focus();
  await page.keyboard.press('Enter');
  await expect(ask(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ask(page)).toHaveCount(0);
  await menu(page).getByRole('button', { name: 'Delete Session' }).evaluate((el: HTMLElement) => el.click());
  await expect(ask(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
});

test('with reduced motion there is nothing to wait for', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openMenu(page);
  expect(await moving(page)).toBe(false);
  const row = await middleOf(page, 'Delete Session');
  await page.touchscreen.tap(row.x, row.y);
  await expect(ask(page)).toBeVisible();
});
