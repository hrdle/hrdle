import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const word = (page: Page) => page.locator('[data-composing-text]');

async function open(page: Page) {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page, { withAgentPane: true });
  await page.route('**/api/keyboard/convert', (route) => {
    const { reading } = route.request().postDataJSON() as { reading: string };
    return route.fulfill({ json: { candidates: reading === 'きょうはいいてんきですね' ? ['今日はいい天気ですね'] : ['赤', '垢'] } });
  });
  await openChatView(page);
  await draft(page).click();
}

const type = async (page: Page, keys: string) => {
  for (const key of keys) await kb(page).getByRole('button', { name: key, exact: true }).first().click();
};

test.describe('the word being composed, in the field', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test('stands at the caret, underlined, and leaves the field and the band alone', async ({ page }, info) => {
    await open(page);
    await draft(page).fill('前の文 後ろの文');
    await draft(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3));
    await type(page, 'あか');
    await expect(word(page)).toHaveText('あか');
    await expect(word(page).locator('..')).toHaveText(/^前の文あか 後ろの文/);
    await expect(draft(page)).toHaveValue('前の文 後ろの文');
    await expect(kb(page).locator('span.border-b-2')).toHaveCount(0);
    // On the field's own line, right after what is before the caret.
    const field = await draft(page).boundingBox();
    const at = await word(page).boundingBox();
    if (!field || !at) throw new Error('not laid out');
    expect(at.x).toBeGreaterThan(field.x + 40);
    expect(at.x).toBeLessThan(field.x + 56);
    expect(at.y).toBeGreaterThanOrEqual(field.y);
    expect(at.y + at.height).toBeLessThanOrEqual(field.y + field.height);
    await page.screenshot({ path: info.outputPath('middle.png') });
    await kb(page).locator('[data-candidate]').first().click();
    await expect(word(page)).toHaveCount(0);
    await expect(draft(page)).not.toHaveAttribute('data-composing');
    await expect(draft(page)).toHaveValue(/^前の文(赤|あか).* 後ろの文$/);
  });

  test('is sent by the send button, with the rest', async ({ page }) => {
    const sent: string[] = [];
    await open(page);
    await page.route('**/prompt', (route) => {
      sent.push(route.request().postData() ?? '');
      return route.fulfill({ json: { success: true } });
    });
    const send = page.getByTestId('chat-composer').getByRole('button', { name: '送信', exact: true });
    await expect(send).toBeDisabled();
    await type(page, 'あか');
    await expect(send).toBeEnabled();
    await send.click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toContain('赤');
    await expect(word(page)).toHaveCount(0);
  });

  test('a long one wraps, the field growing with it, and its candidate is in sight', async ({ page }, info) => {
    await open(page);
    const before = await draft(page).boundingBox();
    const long = 'かなたさはまやらわあかなたさはまやらわあかなたさはまやらわあかなたさはまやらわあかなたさはまやらわあかなたさはまや';
    await type(page, long);
    await expect(word(page)).toHaveText(long);
    const after = await draft(page).boundingBox();
    const at = await word(page).boundingBox();
    const candidate = await kb(page).locator('[data-candidate]').first().boundingBox();
    if (!before || !after || !at || !candidate) throw new Error('not laid out');
    if (info.project.name === 'responsive-mobile') expect(after.height).toBeGreaterThan(before.height + 20);
    expect(at.y + at.height).toBeLessThanOrEqual(after.y + after.height + 1);
    const width = page.viewportSize()?.width ?? 0;
    expect(candidate.x).toBeLessThan(width);
    await page.screenshot({ path: info.outputPath('long.png') });
    // Its height again once the word is gone.
    for (let i = 0; i < long.length; i++) await kb(page).getByRole('button', { name: '削除', exact: true }).click();
    await expect(word(page)).toHaveCount(0);
    await expect.poll(async () => (await draft(page).boundingBox())?.height).toBe(before.height);
  });
});
