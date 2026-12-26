import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { type Page, expect, test } from '@playwright/test';
import type { LearnedChange, LearnedWord } from '../../../../shared/learned-words';
import { bootApp, openChatView, pressInListHeader } from './fixtures';

/** The band goes on from an unfinished reading, and puts first what was picked before. */

/** Unpacked, because a stubbed answer's encoding is not undone by the browser. */
const DICTIONARY = gunzipSync(
  readFileSync(join(import.meta.dirname, '../../../../backend/src/services/keyboard/mozc-words.txt.gz')),
);
const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const key = (page: Page, name: string) => kb(page).getByRole('button', { name, exact: true }).first();
/** What the band offers, in its order. */
const band = (page: Page) => kb(page).locator('[data-candidate]').allTextContents();

/** Flicks a key: 0 stays, then left, up, right, down. */
async function type(page: Page, name: string, dir: 0 | 1 | 2 | 3 | 4) {
  const box = await key(page, name).boundingBox();
  if (!box) throw new Error(`no key ${name}`);
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const [dx, dy] = [[0, 0], [-40, 0], [0, -40], [40, 0], [0, 40]][dir];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy);
  await page.mouse.up();
}

/** Holds a finger on it, as long as the hold takes. */
async function hold(page: Page, name: string) {
  const box = await key(page, name).boundingBox();
  if (!box) throw new Error(`no key ${name}`);
  const cdp = await page.context().newCDPSession(page);
  const touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
  await page.waitForTimeout(700);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

const typeOne = async (page: Page) => {
  await type(page, 'あ', 4);
  await type(page, 'な', 3);
};

test.describe('words before their reading is typed out', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  let sent: LearnedChange[];
  let undone: string[];
  let convert: () => Promise<void>;
  let converted: string;
  /** The candidates a space asks for, and how long they take. */
  let more: { found: string[]; ms: number };

  async function open(page: Page, words: LearnedWord[] = [], chat = true, sessions?: object[]) {
    sent = [];
    undone = [];
    convert = async () => {};
    converted = 'お根';
    more = { found: [], ms: 0 };
    await page.addInitScript(() => {
      localStorage.setItem('hrdle-language', 'ja');
      const fetch = window.fetch.bind(window);
      window.fetch = (input, init) =>
        /\/api\/keyboard\/(engine\.wasm|model)/.test(String(input)) ? Promise.reject(new TypeError('no engine')) : fetch(input, init);
    });
    await bootApp(page, { withAgentPane: true, sessions });
    await page.route('**/api/keyboard/dictionary*', (route) =>
      route.fulfill({ body: DICTIONARY, contentType: 'text/plain; charset=utf-8' }),
    );
    await page.route('**/api/keyboard/learned', (route) => route.fulfill({ json: { words } }));
    await page.route('**/api/keyboard/learned/changes**', (route) => {
      if (route.request().method() === 'DELETE') undone.push(route.request().url().split('/').at(-1) ?? '');
      else sent.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true } });
    });
    await page.route('**/api/keyboard/convert', async (route) => {
      const asked = route.request().postDataJSON() as { reading: string; more: boolean };
      const { reading } = asked;
      if (asked.more) {
        await new Promise((resolve) => setTimeout(resolve, more.ms));
        return route.fulfill({ json: { candidates: more.found } });
      }
      if (reading === 'おね') await convert();
      const known: Record<string, string> = { きょうはいいてんきですね: '今日はいい天気ですね', あかのあお: '赤の青', おね: converted, はーどる: 'ハードル', かっこ: '()' };
      await route.fulfill({ json: { candidates: known[reading] ? [known[reading]] : [] } });
    });
    const loaded = page.waitForEvent('console', (m) => m.text().includes('words to suggest'));
    await page.reload();
    await loaded;
    if (!chat) return;
    await openChatView(page);
    await draft(page).click();
    await expect(kb(page)).toBeVisible();
  }

  test('おね offers お願い, and the conversion arriving late moves none of them', async ({ page }) => {
    await open(page);
    let answer = () => {};
    convert = () => new Promise((resolve) => { answer = resolve; });
    await typeOne(page);
    await expect.poll(() => band(page)).toEqual(['おね', 'お願い', 'お願いします', 'お姉さん', '尾根', 'オネ']);
    const before = await key(page, 'お願い').boundingBox();
    answer();
    await expect.poll(() => band(page)).toEqual(['お根', 'お願い', 'お願いします', 'お姉さん', '尾根', 'オネ', 'おね']);
    expect(await key(page, 'お願い').boundingBox()).toEqual(before);
    await key(page, 'お願い').click();
    await expect(draft(page)).toHaveValue('お願い');
    await expect.poll(() => sent).toMatchObject([{ kind: 'use', reading: 'おねがい', word: 'お願い', chosen: true }]);
  });

  test('a conversion the band has already leaves that place as it was', async ({ page }) => {
    await open(page);
    converted = '尾根';
    let answer = () => {};
    convert = () => new Promise((resolve) => { answer = resolve; });
    await typeOne(page);
    await expect.poll(() => band(page)).toEqual(['おね', 'お願い', 'お願いします', 'お姉さん', '尾根', 'オネ']);
    answer();
    await expect.poll(() => band(page)).toEqual(['尾根', 'お願い', 'お願いします', 'お姉さん', '尾根', 'オネ', 'おね']);
    await kb(page).locator('[data-candidate]').nth(4).click();
    await expect(draft(page)).toHaveValue('尾根');
    await expect.poll(() => sent).toMatchObject([{ reading: 'おね', word: '尾根' }]);
  });

  test('space goes through what was typed, never to a longer word', async ({ page }) => {
    await open(page);
    await typeOne(page);
    await expect.poll(async () => (await band(page))[0]).toBe('お根');
    await key(page, '空白').click();
    await expect.poll(() => band(page)).toEqual(['お根', '尾根', 'オネ', 'おね']);
    await key(page, '確定・送信').click();
    await expect(draft(page)).toHaveValue('尾根');
  });

  test('spaces and Enter pressed before the conversion is back go through what it brings', async ({ page }) => {
    // Twice picked, 尾根 leads, and the place kept for the conversion is the second.
    await open(page, [{ reading: 'おね', word: '尾根', picks: 2, last: 1 }]);
    let answer = () => {};
    convert = () => new Promise((resolve) => { answer = resolve; });
    await typeOne(page);
    await expect.poll(async () => (await band(page)).slice(0, 2)).toEqual(['尾根', 'おね']);
    await key(page, '空白').click();
    await key(page, '確定・送信').click();
    await page.waitForTimeout(200);
    await expect(draft(page)).toHaveValue('');
    answer();
    await expect(draft(page)).toHaveValue('お根');
  });

  test('space stays down while it waits for the conversion, and does not wait for more candidates', async ({ page }) => {
    await open(page);
    more = { found: ['お根', '御根'], ms: 400 };
    let answer = () => {};
    convert = () => new Promise((resolve) => { answer = resolve; });
    await typeOne(page);
    await key(page, '空白').click();
    await key(page, '空白').click();
    await expect(key(page, '空白')).toHaveAttribute('aria-busy', 'true');
    await key(page, '確定・送信').click();
    answer();
    // お根, 尾根, オネ: waiting for more would have made the third 御根.
    await expect(draft(page)).toHaveValue('オネ');
    await expect(key(page, '空白')).not.toHaveAttribute('aria-busy', 'true');
  });

  test('a learned word comes from the first kana, and holding it forgets it until undone', async ({ page }) => {
    await open(page, [{ reading: 'おねがいします', word: 'お願いします', picks: 1, last: 1 }]);
    await type(page, 'あ', 4);
    await expect.poll(() => band(page)).toEqual(['お', 'お願いします', 'オ']);
    await hold(page, 'お願いします');
    await expect.poll(() => band(page)).toEqual(['お', 'オ']);
    await expect(draft(page)).toHaveValue('');
    expect(sent).toMatchObject([{ kind: 'forget', word: 'お願いします' }]);
    await page.getByRole('button', { name: '元に戻す' }).click();
    await expect.poll(() => band(page)).toEqual(['お', 'お願いします', 'オ']);
    await expect.poll(() => undone).toEqual([sent[0].id]);
  });

  test('a commit taken back is unlearned too, and its reading is back with the longer words', async ({ page }) => {
    await open(page);
    await typeOne(page);
    await key(page, 'お願い').click();
    await expect(draft(page)).toHaveValue('お願い');
    await type(page, '確定・送信', 1);
    await expect(draft(page)).toHaveValue('');
    await expect.poll(async () => (await band(page)).slice(1, 3)).toEqual(['お願い', 'お願いします']);
    await expect.poll(() => undone).toEqual([sent[0].id]);
    // Unlearned: one kana does not offer it.
    await key(page, '削除').click();
    await expect.poll(() => band(page)).toEqual(['お', 'オ']);
  });

  test('a name of the session is offered for its kana, after the conversion Enter takes', async ({ page }) => {
    const blocks = [{ blockId: '%1', isActive: true, agent: 'claude', agentSessionId: 'sess-1', currentPath: '/home/dev/project' }];
    const session = { id: 'demo', name: 'demo', state: 'idle', agent: 'claude', agentSessionId: 'sess-1', currentPath: '/home/dev/project', blocks };
    await open(page, [], true, [{ ...session, sttPrompt: 'Hrdle=ハードル' }]);
    const typeHurdle = async () => {
      await type(page, 'は', 0);
      await type(page, 'わ', 3);
      await type(page, 'た', 4);
      await key(page, '濁点と小さい文字').click();
      await type(page, 'ら', 2);
    };
    await typeHurdle();
    await expect.poll(async () => (await band(page)).slice(0, 2)).toEqual(['ハードル', 'Hrdle']);
    await key(page, '確定・送信').click();
    await expect(draft(page)).toHaveValue('ハードル');
    await typeHurdle();
    await key(page, 'Hrdle').click();
    await expect(draft(page)).toHaveValue('ハードルHrdle');
    await expect.poll(() => sent.at(-1)).toMatchObject({ kind: 'use', reading: 'はーどる', word: 'Hrdle', chosen: true });
  });

  test('かっこ offers brackets, and the caret goes in the pair picked', async ({ page }) => {
    await open(page);
    const typeKakko = async () => {
      await type(page, 'か', 0);
      await type(page, 'た', 2);
      await key(page, '濁点と小さい文字').click();
      await type(page, 'か', 4);
    };
    const caret = () =>
      draft(page).evaluate((el: HTMLTextAreaElement) => `${el.value.slice(0, el.selectionStart)}|${el.value.slice(el.selectionEnd)}`);
    await typeKakko();
    await expect.poll(async () => (await band(page)).slice(0, 4)).toEqual(['()', '「」', '（）', 'かっこいい']);
    await expect(key(page, '（）')).toBeInViewport({ ratio: 1 });
    await key(page, '「」').click();
    await expect.poll(caret).toBe('「|」');
    await expect.poll(() => sent.at(-1)).toMatchObject({ reading: 'かっこ', word: '「」' });
    await type(page, '確定・送信', 1);
    await expect.poll(caret).toBe('|');
    await expect.poll(async () => (await band(page))[1]).toBe('「」');
    await key(page, '確定・送信').click();
    await expect.poll(caret).toBe('(|)');
    await key(page, '@').click();
    await expect.poll(caret).toBe('(@|)');
    await key(page, '削除').click();
    await key(page, '削除').click();
    await expect.poll(caret).toBe('|');
  });

  test('settings forget every word, after asking', async ({ page }) => {
    await open(page, [{ reading: 'おねがい', word: 'お願い', picks: 1, last: 1 }], false);
    const cleared = page.waitForRequest((r) => r.method() === 'DELETE' && r.url().endsWith('/api/keyboard/learned'));
    await page.locator('[data-onboarding="session-list"]').first().click();
    await pressInListHeader(page, '設定');
    await page.getByRole('button', { name: /^表示(\s|$)/ }).first().click();
    await expect(page.getByText('1 語', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '全部消す…' }).click();
    await page.getByRole('button', { name: '全部消す', exact: true }).click();
    await cleared;
    await expect(page.getByText('0 語', { exact: true })).toBeVisible();
  });

  test('words the server cannot read are said to be, and can still be cleared', async ({ page }) => {
    await open(page, [], false);
    await page.route('**/api/keyboard/learned', (route) =>
      route.request().method() === 'GET' ? route.fulfill({ status: 500, json: {} }) : route.fulfill({ json: { success: true } }),
    );
    await page.reload();
    await page.locator('[data-onboarding="session-list"]').first().click();
    await pressInListHeader(page, '設定');
    await page.getByRole('button', { name: /^表示(\s|$)/ }).first().click();
    await expect(page.getByText('学習した語を読めませんでした')).toBeVisible();
    await expect(page.getByRole('link', { name: 'BSD 3-Clause' })).toHaveAttribute('href', '/licenses');
    await page.getByRole('button', { name: '全部消す…' }).click();
    await page.getByRole('button', { name: '全部消す', exact: true }).click();
    await expect(page.getByText('0 語', { exact: true })).toBeVisible();
  });

  test('more candidates than fit are all shown above the keys, and one is picked there', async ({ page }, info) => {
    await open(page);
    more = { found: ['小根', '緒根', '御根', '大根', '尾音', '男音'], ms: 0 };
    await typeOne(page);
    const all = key(page, '候補をすべて表示');
    await expect(all).toBeVisible();
    await page.screenshot({ path: info.outputPath('band.png') });
    await all.click();
    const panel = page.locator('[data-candidate-panel]');
    await expect(panel.getByRole('button', { name: '男音' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('panel.png') });
    const [keys, shown] = [await kb(page).boundingBox(), await panel.boundingBox()];
    if (!keys || !shown) throw new Error('not on screen');
    expect(shown.x).toBeGreaterThanOrEqual(0);
    expect(shown.y).toBeGreaterThanOrEqual(0);
    expect(shown.x + shown.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    expect(shown.y + shown.height <= keys.y || shown.y >= keys.y + keys.height).toBe(true);
    const rights = await panel.locator('button').evaluateAll((bs) => bs.map((b) => b.getBoundingClientRect().right));
    expect(Math.max(...rights)).toBeLessThanOrEqual(shown.x + shown.width);
    const picked = panel.getByRole('button', { name: '御根' });
    const at = await picked.boundingBox();
    await picked.click();
    // A second touch there is not for what was behind it.
    await page.mouse.click((at?.x ?? 0) + 5, (at?.y ?? 0) + 5);
    await expect(draft(page)).toHaveValue('御根');
    await expect(panel).toHaveCount(0);
    await expect(kb(page)).toBeVisible();
    await expect(all).toHaveCount(0);
  });

  test('the panel folds back, and stays while the word goes on', async ({ page }) => {
    await open(page);
    await typeOne(page);
    await key(page, '候補をすべて表示').click();
    const panel = page.locator('[data-candidate-panel]');
    await type(page, 'か', 0);
    await expect(panel.getByRole('button', { name: 'おねか' })).toBeVisible();
    await key(page, '候補をたたむ').click();
    await expect(page.locator('[data-candidate-panel]')).toHaveCount(0);
    await expect(draft(page)).toHaveValue('');
  });

  test('the candidate space has come to is in sight', async ({ page }) => {
    await open(page);
    more = { found: ['小根小根', '緒根緒根', '御根御根', '大根大根', '尾音尾音', '男音男音'], ms: 0 };
    await typeOne(page);
    for (let i = 0; i < 9; i++) {
      await key(page, '空白').click();
      const seen = await kb(page).locator('[data-chosen]').evaluate((el) => {
        const [c, b] = [el.getBoundingClientRect(), (el.parentElement as HTMLElement).getBoundingClientRect()];
        return c.left >= b.left - 1 && c.right <= b.right + 1;
      });
      expect(seen).toBe(true);
    }
  });

  test('one clause of a sentence is put right by itself', async ({ page }, info) => {
    await open(page);
    await type(page, 'あ', 0);
    await type(page, 'か', 0);
    await type(page, 'な', 4);
    await type(page, 'あ', 0);
    await type(page, 'あ', 4);
    await expect.poll(async () => (await band(page))[0]).toBe('赤の青');
    more = { found: ['垢の'], ms: 0 };
    await key(page, '空白').click();
    const panel = page.locator('[data-candidate-panel]');
    const clauses = panel.locator('[data-clauses] button');
    await expect(clauses).toHaveText(['赤の', '青']);
    await clauses.nth(0).click();
    await page.screenshot({ path: info.outputPath('clauses.png') });
    await panel.locator('[data-writing]').filter({ hasText: /^垢の$/ }).click();
    await expect(clauses).toHaveText(['垢の', '青']);
    await expect(draft(page)).toHaveValue('');
    await page.waitForTimeout(450);
    await kb(page).getByRole('button', { name: /確定/ }).first().click();
    await expect(draft(page)).toHaveValue('垢の青');
    await expect(panel).toHaveCount(0);
  });
});
