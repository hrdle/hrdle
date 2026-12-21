import { type Page, expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * Every text field on a touch screen gets Hrdle's flick keyboard, not the
 * system's: one keyboard that follows the focus, at the pane keyboard's spot
 * on a tablet and under everything on a phone held upright. Passwords keep the
 * system's, for its password manager.
 */

const kb = (page: Page) => page.locator('[data-field-keyboard] [data-soft-keyboard]');
const key = (page: Page, label: RegExp) => kb(page).locator('button').filter({ hasText: label }).first();
const enter = (page: Page) => kb(page).getByRole('button', { name: /確定/ }).first();

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x + a.width > b.x + 1 && a.x < b.x + b.width - 1 && a.y + a.height > b.y + 1 && a.y < b.y + b.height - 1;

/** Fields put on the page by the test, so each case is one element and nothing else. */
async function addFields(page: Page) {
  await page.evaluate(() => {
    const layer = document.createElement('div');
    layer.id = 'probe';
    layer.style.cssText = 'position:fixed;inset:0;z-index:70;display:flex;flex-direction:column;justify-content:flex-end;gap:4px;padding:8px;background:rgba(0,0,0,.4)';
    layer.innerHTML = `
      <input id="plain" type="text">
      <input id="secret" type="password">
      <div data-system-keyboard><input id="opted-out" type="text"></div>
      <form id="form"><input id="in-form" type="text"></form>
      <textarea id="area"></textarea>
      <input id="last" type="text" style="margin-bottom:4px">`;
    document.body.append(layer);
    (window as unknown as { submitted: number }).submitted = 0;
    document.getElementById('form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      (window as unknown as { submitted: number }).submitted++;
    });
  });
}

test.describe('the keyboard for every other field', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page);
    await addFields(page);
  });

  test('a text field takes it and the system keyboard stays down', async ({ page }) => {
    const field = page.locator('#plain');
    await field.tap();
    await expect(kb(page)).toHaveCount(1);
    await expect(field).toHaveAttribute('inputmode', 'none');
    await key(page, /^か/).tap();
    await enter(page).tap();
    await expect(field).toHaveValue('か');
    await expect(field).toBeFocused();
  });

  test('a password, and a field marked for the system, keep the system keyboard', async ({ page }) => {
    for (const id of ['#secret', '#opted-out']) {
      await page.locator(id).tap();
      await page.waitForTimeout(300);
      await expect(kb(page)).toHaveCount(0);
      expect(await page.locator(id).getAttribute('inputmode')).toBeNull();
    }
  });

  test('Enter with nothing composed submits the form, and a text area takes a new line', async ({ page }) => {
    await page.locator('#in-form').tap();
    await enter(page).tap();
    await expect.poll(() => page.evaluate(() => (window as unknown as { submitted: number }).submitted)).toBe(1);
    await page.locator('#area').tap();
    await key(page, /^か/).tap();
    await enter(page).tap();
    await enter(page).tap();
    await expect(page.locator('#area')).toHaveValue('か\n');
  });

  test('a field the keyboard would cover is lifted above it', async ({ page }) => {
    const field = page.locator('#last');
    await field.tap();
    await expect(kb(page)).toHaveCount(1);
    await page.waitForTimeout(200);
    expect(overlaps((await field.boundingBox()) as Box, (await kb(page).boundingBox()) as Box)).toBe(false);
  });

  test('the OS key hands a field to the system keyboard, and back', async ({ page }) => {
    const field = page.locator('#plain');
    await field.tap();
    await kb(page).getByRole('button', { name: 'OS のキーボード' }).tap();
    await expect(kb(page)).toHaveCount(0);
    await expect(field).toBeFocused();
    expect(await field.getAttribute('inputmode')).toBeNull();
    await page.getByRole('button', { name: 'Hrdle のキーボードに戻す' }).tap();
    await expect(kb(page)).toHaveCount(1);
    await expect(field).toHaveAttribute('inputmode', 'none');
  });

  test('it goes when the field loses the focus', async ({ page }) => {
    await page.locator('#plain').tap();
    await expect(kb(page)).toHaveCount(1);
    await page.evaluate(() => document.getElementById('probe')?.remove());
    await expect(kb(page)).toHaveCount(0, { timeout: 2000 });
  });
});

test.describe('the app\'s own fields', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page);
    await page.locator('[data-onboarding="session-list"]').first().click();
    await expect(page.getByRole('button', { name: 'セッション', exact: true })).toBeVisible();
  });

  test('the session search types with it', async ({ page }) => {
    if (test.info().project.name === 'responsive-mobile') await page.getByRole('button', { name: '検索' }).click();
    const search = page.getByPlaceholder('セッション…').filter({ visible: true });
    await search.tap();
    await expect(kb(page)).toHaveCount(1);
    await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).tap();
    await key(page, /^mno/).tap();
    await expect(search).toHaveValue('m');
  });

  test("Enter in the new session's name runs what Enter does there", async ({ page }) => {
    const created = page.waitForRequest((r) => r.method() === 'POST' && /\/api\/sessions$/.test(r.url()));
    await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
    const name = page.getByPlaceholder('空欄で自動生成').filter({ visible: true });
    await name.tap();
    await expect(kb(page)).toHaveCount(1);
    expect(overlaps((await name.boundingBox()) as Box, (await kb(page).boundingBox()) as Box)).toBe(false);
    await enter(page).tap();
    await created;
  });
});
