import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView, showConversation } from './fixtures';

/** Text of the chat selected by a held finger, by the page itself and as in the terminal. */

// The tablet's here says it is an iPad, where selecting is the system's.
test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36' });

const LINES = '段落の一つ目です。リンゴを買いました。\n\n- 項目の**いち**\n- 項目のに\n\n```\nconst a = 1;\nconst b = 2;\n```\n\n最後の行です。';
const list = (page: Page) => page.getByTestId('conversation-scroll');
const mode = (page: Page) => page.getByText('テキストを選択中');
const handle = (page: Page, edge: 'S' | 'E') => page.locator('[data-selection-control]').filter({ hasText: new RegExp(`^${edge}$`) });
const preview = (page: Page) => page.locator('[data-selection-control] > pre');

async function open(page: Page, messages?: Parameters<typeof showConversation>[1]) {
  test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-language', 'ja');
    Object.assign(window, { copies: [] });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => void (window as unknown as { copies: string[] }).copies.push(text) } });
  });
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await showConversation(page, messages ?? [
    { id: 'u', role: 'user', content: '見せて' },
    { id: 'a', role: 'assistant', content: LINES },
  ]);
  await page.waitForTimeout(600);
  const cdp = await page.context().newCDPSession(page);
  const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) => {
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  return { touch, copies: () => page.evaluate(() => (window as unknown as { copies: string[] }).copies) };
}

/** The middle of some of the chat's words. */
const at = (page: Page, words: string) =>
  list(page).evaluate((el, words) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
      const i = n.data.indexOf(words);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + words.length);
      const b = r.getBoundingClientRect();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, right: b.right, left: b.left };
    }
    throw new Error(`no ${words}`);
  }, words);
const centre = async (l: ReturnType<typeof handle>) => {
  const b = await l.boundingBox();
  if (!b) throw new Error('no handle');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test('a held finger selects a word, dragging takes more, and it is copied with its lines', async ({ page }, info) => {
  const { touch, copies } = await open(page);
  await touch('touchStart', await at(page, 'リンゴ'));
  await expect(mode(page)).toBeVisible();
  await expect(preview(page)).toHaveText('リンゴ');
  const to = await at(page, 'に');
  await touch('touchMove', { x: to.x + 4, y: to.y - 20 });
  await touch('touchMove', { x: to.x + 4, y: to.y });
  await touch('touchEnd');
  await expect(handle(page, 'S')).toBeVisible();
  await expect(handle(page, 'E')).toBeVisible();
  await page.screenshot({ path: info.outputPath('selected.png') });
  // The panel is clear of what is selected and of its handles.
  const [panel, s, e] = await Promise.all([preview(page).locator('..'), handle(page, 'S'), handle(page, 'E')].map((l) => l.boundingBox()));
  if (!panel || !s || !e) throw new Error('not laid out');
  expect(panel.y + panel.height <= s.y || panel.y >= e.y + e.height).toBe(true);
  await page.getByRole('button', { name: 'コピー', exact: true }).tap();
  await expect(mode(page)).toHaveCount(0);
  await expect(page.getByText('コピーしました')).toBeVisible();
  expect(await copies()).toEqual(['リンゴを買いました。\n\n項目のいち\n項目のに']);
});

test('the handles move the ends, and never past each other', async ({ page }) => {
  const { touch } = await open(page);
  await touch('touchStart', await at(page, 'リンゴ'));
  await expect(preview(page)).toHaveText('リンゴ');
  await touch('touchEnd');
  const [word, far] = [await at(page, 'リンゴ'), await at(page, '買')];
  const e = await centre(handle(page, 'E'));
  await touch('touchStart', e);
  await touch('touchMove', { x: e.x + (far.right - word.right) / 2, y: e.y });
  await touch('touchMove', { x: e.x + far.right - word.right, y: e.y });
  await touch('touchEnd');
  await expect(preview(page)).toHaveText('リンゴを買');
  const s = await centre(handle(page, 'S'));
  const first = await at(page, '目です');
  await touch('touchStart', s);
  await touch('touchMove', { x: s.x + first.left - word.left, y: s.y + 1 });
  await touch('touchEnd');
  await expect(preview(page)).toHaveText('目です。リンゴを買');
  const again = await centre(handle(page, 'E'));
  await touch('touchStart', again);
  await touch('touchMove', { x: first.left - 40, y: again.y });
  await touch('touchEnd');
  await expect(preview(page)).toHaveText('目です。リンゴを買');
});

test('code keeps its lines as they are', async ({ page }) => {
  const { touch } = await open(page);
  await touch('touchStart', await at(page, 'const'));
  await expect(mode(page)).toBeVisible();
  const end = await at(page, '2');
  await touch('touchMove', { x: end.right + 1, y: end.y });
  await touch('touchEnd');
  expect(await preview(page).textContent()).toMatch(/^const a = 1;\nconst b = 2/);
});

test('a tap lets go of it, and a finger that scrolls selects nothing', async ({ page }) => {
  const { touch, copies } = await open(page);
  const from = await at(page, 'リンゴ');
  await touch('touchStart', from);
  await expect(mode(page)).toBeVisible();
  await touch('touchEnd');
  const other = await at(page, '最後');
  await touch('touchStart', other);
  await touch('touchEnd');
  await expect(mode(page)).toHaveCount(0);
  expect(await page.evaluate(() => getSelection()?.isCollapsed)).toBe(true);
  await touch('touchStart', from);
  for (let y = 4; y < 60; y += 8) await touch('touchMove', { x: from.x, y: from.y - y });
  await page.waitForTimeout(600);
  await touch('touchEnd');
  await expect(mode(page)).toHaveCount(0);
  expect(await copies()).toEqual([]);
});

test('held at the edge it scrolls on, and all of it is copied', async ({ page }) => {
  const many = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, role: 'assistant' as const, content: `言葉${i}番。` }));
  const { touch, copies } = await open(page, many);
  const box = await list(page).boundingBox();
  if (!box) throw new Error('no list');
  await list(page).evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(300);
  await touch('touchStart', await at(page, '言葉59'));
  await expect(mode(page)).toBeVisible();
  await touch('touchMove', { x: box.x + 40, y: box.y + 20 });
  await expect.poll(async () => (await preview(page).textContent()) ?? '', { timeout: 20_000 }).toMatch(/^[^]*言葉15番/);
  await touch('touchEnd');
  await page.getByRole('button', { name: 'コピー', exact: true }).tap();
  const text = (await copies())[0];
  for (let i = 16; i < 59; i++) expect(text).toContain(`言葉${i}番。`);
});
