import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/**
 * The page's own kana-kanji engine is 31MB of model and wasm. When that
 * download hangs - a phone's connection, a proxy holding the response - the
 * server converts instead, and Settings says so rather than "Loading" forever.
 */

const SELF_TEST = { reading: 'きょうはいいてんきですね', expect: '今日はいい天気ですね' };

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
});

async function stallBrowserEngine(page: Page) {
  // The headers arrive and a first piece of the body, then nothing more: a
  // download stalled part way. A route cannot hold a body open, so fetch is
  // answered in the page. (A request whose headers never come is aborted by
  // authFetch's own timeout; one whose body stops is not.)
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!/\/api\/keyboard\/(engine\.wasm|model)/.test(url)) return fetch(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(1 << 20));
        },
      });
      return Promise.resolve(new Response(body, { headers: { 'Content-Length': String(10_000_000) } }));
    };
  });
}

/** After bootApp, so this answers before its catch-all. */
async function serverConverts(page: Page) {
  await page.route('**/api/keyboard/convert', async (route) => {
    const { reading } = route.request().postDataJSON() as { reading: string };
    const candidates = reading === SELF_TEST.reading ? [SELF_TEST.expect] : reading === 'かんじへんかん' ? ['漢字変換'] : [];
    await route.fulfill({ json: { candidates } });
  });
}

/** The page's converter, the same module instance the keyboard and Settings use. */
async function converter(page: Page, run: string): Promise<unknown> {
  return page.evaluate(async (body) => {
    // The URL the app loaded it from: after a hot update Vite adds a query,
    // and the bare path would be a second instance nobody else reads.
    const loaded = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .find((name) => name.includes('/src/keyboard/kana-kanji.ts'));
    const { kanaKanji } = await import(/* @vite-ignore */ loaded ?? '/src/keyboard/kana-kanji.ts');
    return new Function('kanaKanji', `return (async () => { ${body} })()`)(kanaKanji);
  }, run);
}

test('a reading converts on the server while the page engine is stalled', async ({ page }) => {
  await stallBrowserEngine(page);
  await bootApp(page);
  await serverConverts(page);
  const got = await converter(page, `
    kanaKanji.start();
    const t0 = performance.now();
    const candidates = await kanaKanji.convert('かんじへんかん', '');
    return { candidates, ms: performance.now() - t0, state: kanaKanji.state };
  `);
  expect(got).toMatchObject({ candidates: ['漢字変換'], state: 'server' });
  // It did not sit out the grace first.
  expect((got as { ms: number }).ms).toBeLessThan(3_000);
});

test('Settings shows the server converting once the grace has passed', async ({ page }) => {
  await stallBrowserEngine(page);
  await bootApp(page);
  await serverConverts(page);
  await converter(page, 'kanaKanji.start();');
  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.getByRole('button', { name: '設定' }).first().click();
  await page.getByRole('button', { name: /^表示(\s|$)/ }).first().click();
  // How far the download got stays in view after the server has taken over.
  const row = page.getByText(/サーバーで変換|ダウンロード中/).first();
  await expect(row).toHaveText(/^サーバーで変換（変換モデルをダウンロード中 \d+%）$/, { timeout: 15_000 });
});

test('a download shows its bar over the app and in the keyboard band, moving nothing', async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  await stallBrowserEngine(page);
  await bootApp(page, { withAgentPane: true });
  const line = page.locator('[data-model-download]');
  await expect(line).toBeVisible();
  // One megabyte of ten, plus the model's twenty-one.
  await expect(line).toHaveAttribute('aria-valuenow', '3');
  await openChatView(page);
  await page.getByTestId('chat-composer').locator('textarea').click();
  const chip = page.locator('[data-model-download-chip]');
  await expect(chip).toHaveText('変換モデル 3%');
  const box = await chip.boundingBox();
  const kb = await page.locator('[data-soft-keyboard]').boundingBox();
  if (!box || !kb) throw new Error('not laid out');
  expect(box.x + box.width).toBeLessThanOrEqual(kb.x + kb.width);
  // Beside the band's chips, never over them; and gone while there are candidates.
  const paste = await page.locator('[data-soft-keyboard]').getByRole('button', { name: '貼り付け' }).boundingBox();
  if (!paste) throw new Error('no paste chip');
  expect(paste.x + paste.width).toBeLessThanOrEqual(box.x);
  await page.locator('[data-soft-keyboard]').getByRole('button', { name: 'か', exact: true }).first().click();
  await expect(chip).toHaveCount(0);
  await expect(line).toBeVisible();
});

test('a download that fails says so once, and Settings that it will be fetched again', async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  // In the page: the route table answers in an order bootApp decides.
  await page.addInitScript((selfTest) => {
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (/\/api\/keyboard\/(engine\.wasm|model)/.test(url)) return Promise.resolve(new Response('', { status: 503 }));
      if (/\/api\/keyboard\/convert/.test(url)) return Promise.resolve(Response.json({ candidates: [selfTest] }));
      return fetch(input, init);
    };
  }, SELF_TEST.expect);
  await bootApp(page);
  await expect(page.getByText('サーバーで変換し、あとでもう一度ダウンロードします')).toHaveCount(1);
  await expect(page.locator('[data-model-download]')).toHaveCount(0);
  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.getByRole('button', { name: '設定' }).first().click();
  await page.getByRole('button', { name: /^表示(\s|$)/ }).first().click();
  await expect(page.getByText('サーバーで変換（変換モデルは、あとでもう一度ダウンロードします）')).toBeVisible();
});

test('a script that did not load is the connection failing, not an engine that does not work', async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  let asked = 0;
  await page.route(/wllama[^/]*\.js/, (route) => {
    asked++;
    return route.abort('failed');
  });
  await bootApp(page);
  await expect.poll(() => asked).toBeGreaterThan(0);
  await expect(page.getByText('あとでもう一度ダウンロードします')).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem('hrdle-keyboard-engine-broken'))).toBeNull();
});
