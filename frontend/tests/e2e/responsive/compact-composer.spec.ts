import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const composer = (page: Page) => page.getByTestId('chat-composer');
const draft = (page: Page) => composer(page).locator('textarea');
const send = (page: Page) => composer(page).getByRole('button', { name: '送信', exact: true });
const mic = (page: Page) => page.getByTestId('chat-mic');
const more = (page: Page) => composer(page).getByRole('button', { name: '添付と送信履歴' });
const box = async (l: ReturnType<typeof mic>) => {
  const b = await l.boundingBox();
  if (!b) throw new Error('not laid out');
  return { ...b, middle: b.y + b.height / 2, bottom: b.y + b.height, right: b.x + b.width };
};

test.beforeEach(async ({ page }) => {
  test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
});

test('with the keyboard up, the box is one row and its other buttons are under the keys', async ({ page }, info) => {
  test.skip(info.project.name !== 'responsive-mobile', 'where the keyboard is under the box');
  expect((await box(mic(page))).y).toBeGreaterThan((await box(draft(page))).bottom - 8);
  await draft(page).click();
  await expect(kb(page)).toBeVisible();
  await page.waitForTimeout(400);
  const [field, to, voice, plus, os] = await Promise.all([draft(page), send(page), mic(page), more(page), kb(page).getByRole('button', { name: 'OS のキーボード' })].map(box));
  expect(Math.abs(to.middle - field.middle)).toBeLessThan(3);
  expect(to.x).toBeGreaterThan(field.right - 1);
  for (const b of [voice, plus]) {
    expect(b.y).toBeGreaterThan(os.bottom - 8);
    expect(b.bottom).toBeLessThanOrEqual(page.viewportSize()?.height ?? 0);
    expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
  }
  expect(plus.right).toBeLessThan(voice.x);
  await page.screenshot({ path: info.outputPath('compact.png') });

  // The menu opens over the keys, which stay.
  await more(page).click();
  await expect(page.getByRole('menuitem').first()).toBeVisible();
  await expect(kb(page)).toBeVisible();
  await page.screenshot({ path: info.outputPath('menu.png') });
  const item = await box(page.getByRole('menuitem').first());
  const onTop = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[role=menuitem]'), { x: item.x + 40, y: item.middle });
  expect(onTop).toBe(true);
  await draft(page).click();
  await expect(page.getByRole('menuitem')).toHaveCount(0);

  // With words in it, still one row; with more, the button stays at the last line.
  await draft(page).fill('はい');
  expect(Math.abs((await box(send(page))).middle - (await box(draft(page))).middle)).toBeLessThan(3);
  const clear = await box(page.getByTestId('chat-clear'));
  expect(Math.abs(clear.middle - (await box(send(page))).middle)).toBeLessThan(1);
  await draft(page).fill('一行目\n二行目\n三行目');
  await page.screenshot({ path: info.outputPath('lines.png') });
  expect(Math.abs((await box(send(page))).bottom - (await box(draft(page))).bottom)).toBeLessThan(8);

  // Put away, everything is back where it was.
  await draft(page).fill('');
  await draft(page).blur();
  await expect(kb(page)).toHaveCount(0);
  await expect.poll(async () => (await box(mic(page))).y > (await box(draft(page))).bottom - 8).toBe(true);
});

test('a keyboard with a place of its own leaves the box as it is', async ({ page }, info) => {
  test.skip(info.project.name !== 'responsive-tablet', 'where the keyboard is docked');
  await draft(page).click();
  await expect(kb(page)).toBeVisible();
  await expect(kb(page).getByTestId('chat-mic')).toHaveCount(0);
  expect((await box(mic(page))).y).toBeGreaterThan((await box(draft(page))).bottom - 8);
});
