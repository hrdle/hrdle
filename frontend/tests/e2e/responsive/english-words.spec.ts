import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** The band offers the person's own English words from the first letter, as it does kana-kanji candidates. */

const WORDS = ['push', 'PR', 'GitHub', 'NOTES.md', 'git', 'main', 'merge'];
const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const key = (page: Page, name: string) => kb(page).getByRole('button', { name, exact: true }).first();
const switchFace = (page: Page) => kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).click();

test.describe('English words', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page, { withAgentPane: true });
    await page.route('**/api/keyboard/words', (route) => route.fulfill({ json: { words: WORDS } }));
    await openChatView(page);
    await draft(page).click();
    await expect(kb(page)).toBeVisible();
  });

  test('a word picked after kana goes in without a space and brings kana back', async ({ page }) => {
    await key(page, 'か').click();
    await switchFace(page);
    await key(page, 'ghi').click();
    await expect(key(page, 'GitHub')).toBeVisible();
    await expect(key(page, 'git')).toBeVisible();
    await expect(key(page, 'push')).toHaveCount(0);
    await key(page, 'GitHub').click();
    await expect(draft(page)).toHaveValue('かGitHub');
    await expect(key(page, 'か')).toBeVisible();
    await expect(key(page, 'git')).toHaveCount(0);
  });

  test('another letter brings the band back to its first candidate', async ({ page }) => {
    const many = Array.from({ length: 12 }, (_, i) => `gg-long-word-${i}`);
    await page.route('**/api/keyboard/words', (route) => route.fulfill({ json: { words: many } }));
    await page.reload();
    await draft(page).click();
    await switchFace(page);
    await key(page, 'ghi').click();
    await key(page, 'gg-long-word-11').scrollIntoViewIfNeeded();
    await expect(key(page, 'gg-long-word-0')).not.toBeInViewport();
    await key(page, 'ghi').click();
    await expect(key(page, 'gg-long-word-0')).toBeInViewport({ ratio: 1 });
  });

  test('the next word on the letters stays there', async ({ page }) => {
    await switchFace(page);
    await key(page, 'ghi').click();
    await key(page, '空白').click();
    await key(page, 'mno').click();
    await key(page, 'main').click();
    await expect(draft(page)).toHaveValue('g main');
    await expect(key(page, 'ghi')).toBeVisible();
  });

  test('a candidate looks as a kana-kanji one does, and moves nothing', async ({ page }) => {
    const style = (name: string) =>
      key(page, name).evaluate((el) => {
        const s = getComputedStyle(el);
        return [s.height, s.fontSize, s.fontFamily, s.fontWeight, s.color, s.backgroundColor, s.borderRadius, s.paddingLeft];
      });
    const height = async () => (await kb(page).boundingBox())?.height;
    const before = await height();
    await key(page, 'か').click();
    const kana = await style('カ');
    await switchFace(page);
    await key(page, 'ghi').click();
    expect(await style('GitHub')).toEqual(kana);
    expect(await height()).toBe(before);
  });
});
