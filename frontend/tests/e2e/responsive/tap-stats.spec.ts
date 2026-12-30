import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** Turned on, presses put right are counted with their reason, and nothing of the text is kept. */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const key = (page: Page, name: string) => kb(page).getByRole('button', { name, exact: true }).first();
/** What is saved once the page is hidden, or a moment after the last press. */
const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('hrdle-keyboard-tap-stats') ?? 'null'));

async function open(page: Page, on: boolean) {
  await page.addInitScript((measure) => {
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-keyboard-measure-taps', String(measure));
  }, on);
  await bootApp(page, { withAgentPane: true });
  await page.goto('/');
  await openChatView(page);
  await page.getByTestId('chat-composer').locator('textarea').click();
  await expect(kb(page)).toBeVisible();
}

const typeAndPutRight = async (page: Page) => {
  // Near the edge it shares with the key meant: pressed in its middle, it was meant itself.
  const box = await key(page, 'か').boundingBox();
  if (!box) throw new Error('no key');
  await key(page, 'か').tap({ position: { x: box.width - 5, y: box.height / 2 } });
  await key(page, '削除').tap();
  await key(page, 'さ').tap();
  await key(page, 'ま').tap();
  await key(page, '空白').or(key(page, '次候補')).first().tap();
};

test.describe('measuring the presses', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test('off, nothing is kept', async ({ page }) => {
    await open(page, false);
    await typeAndPutRight(page);
    await page.waitForTimeout(2500);
    expect(await saved(page)).toBeNull();
  });

  test('on, a press put right is counted, shown in the settings and cleared there', async ({ page }) => {
    await open(page, true);
    await typeAndPutRight(page);
    await expect.poll(async () => Object.values((await saved(page))?.stats['kana/off'].taps ?? {}).length).toBeGreaterThan(1);
    const group = (await saved(page)).stats['kana/off'];
    expect(Object.values(group.taps as Record<string, { n: number }>).reduce((n, o) => n + o.n, 0)).toBe(3);
    expect(Object.keys(group.fixes)).toEqual(['slip|かきくけこ|さしすせそ']);

    await page.getByTestId(/block-menu/).first().click();
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByText('表示', { exact: true }).first().click();
    const row = page.locator('[data-tap-stats="kana/off"]');
    await row.scrollIntoViewIfNeeded();
    await expect(row).toContainText('3打鍵のうちミス1回');
    await expect(row).toContainText('中央からのずれ: 左へ');
    await page.getByRole('button', { name: '消去', exact: true }).click();
    await expect(row).toHaveCount(0);
    expect(await saved(page)).toBeNull();
    await page.getByRole('button', { name: '元に戻す', exact: true }).click();
    await expect(row).toBeVisible();
  });
});
