import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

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
  const row = page.getByText(/サーバーで変換|読み込み中/).first();
  await expect(row).toHaveText(/^読み込み中（\d+%）$/);
  await expect(row).toHaveText(/^サーバーで変換（このブラウザ用を読み込み中 \d+%）$/, { timeout: 15_000 });
});
