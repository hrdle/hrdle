import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * The transcribers on the settings screen: arranged in the order an utterance
 * tries them, and the local engine installed only after its size has been
 * shown and agreed to, taking speech only at the place it is put.
 */

const SIZES = { downloadBytes: 359_000_000, installedBytes: 363_000_000, memoryBytes: 600_000_000 };

const LABELS: Record<string, string> = { groq: 'Groq', custom: 'mybox', local: 'Haas' };
const UNPLACED = ['local', 'groq', 'custom'];

/**
 * A server whose download takes two polls, ordering its transcribers as the
 * real one does (`sttOrderOf` and `sttTargets`).
 */
async function stubSpeech(
  page: Page,
  options: { supported?: boolean; installed?: boolean; url?: string; groqKey?: boolean; gone?: boolean; version?: { model: string; engine?: string } } = {},
) {
  const calls: string[] = [];
  let polls = -1;
  let installed = options.installed ?? false;
  let url = options.url;
  let stored: string[] | null = options.gone ? ['local', 'groq', 'custom'] : null;
  let fallback = !options.gone;
  // Deleted by hand: still where speech goes until removed here.
  let gone = options.gone ?? false;
  const groqKey = options.groqKey ?? true;

  const order = () => {
    if (stored) return stored;
    const first = url ? 'custom' : 'groq';
    return [first, ...UNPLACED.filter((p) => p !== first)];
  };
  const heard = () => {
    if (gone) return [LABELS.local];
    const setUp = (p: string) => (p === 'groq' ? groqKey : p === 'custom' ? !!url : installed);
    const ready = order().filter(setUp).map((p) => LABELS[p]);
    return fallback ? ready : ready.slice(0, 1);
  };

  await page.route('**/api/glasses/local-stt**', async (route) => {
    const method = route.request().method();
    if (method !== 'GET') calls.push(method);
    if (method === 'POST') polls = 2;
    if (method === 'DELETE') {
      installed = false;
      gone = false;
    }
    if (method === 'GET' && polls >= 0 && polls-- === 0) installed = true;
    await route.fulfill({
      json: {
        supported: options.supported ?? true,
        installed,
        ...SIZES,
        version: options.version,
        ...(polls >= 0 ? { installing: { receivedBytes: 100_000_000, totalBytes: SIZES.downloadBytes } } : {}),
      },
    });
  });
  await page.route('**/api/glasses/settings', async (route) => {
    if (route.request().method() === 'PUT') {
      const patch = route.request().postDataJSON();
      if ('sttEndpointUrl' in patch) {
        url = patch.sttEndpointUrl ?? undefined;
        const { sttOrder: _, ...endpoint } = patch;
        calls.push(`endpoint ${JSON.stringify(endpoint)}`);
      }
      if ('sttOrder' in patch) {
        stored = patch.sttOrder;
        calls.push(`order ${patch.sttOrder.join(' ')}`);
      }
      if ('sttFallback' in patch) {
        fallback = patch.sttFallback === 'on';
        if (fallback) gone = false;
        calls.push(`fallback ${patch.sttFallback}`);
      }
    }
    await route.fulfill({
      json: {
        hasApiKey: groqKey,
        hasEndpointKey: false,
        sttEndpoint: {
          provider: order()[0],
          order: order(),
          url: url ?? null,
          model: null,
          fallback,
          providers: ['groq', 'custom', ...(installed ? ['local'] : [])],
          route: heard(),
          localGone: gone,
        },
      },
    });
  });
  return calls;
}

async function openSettings(page: Page) {
  await page.locator('[data-onboarding="session-list"]').click();
  await page.getByRole('button', { name: '設定' }).first().click();
  await expect(page.getByRole('heading', { name: '設定' })).toBeVisible();
  // Tablet: the page column. Phone: the list, whose rows carry their value.
  await page.getByRole('button', { name: /^音声入力/ }).click();
  await expect(destinations(page)).toBeVisible();
}

const settings = (page: Page) =>
  page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '文字起こし' }) });

/** The transcribers in the order an utterance tries them; a number marks each one it reaches. */
const destinations = (page: Page) => page.getByRole('list', { name: '文字起こし' });

async function expectOrder(page: Page, names: string[]) {
  await expect
    .poll(() => destinations(page).getByRole('listitem').evaluateAll((items) => items.map((i) => i.getAttribute('aria-label'))))
    .toEqual(names);
}

/** The confirmation a page lays over Settings. */
const confirm = (page: Page) => page.getByRole('alertdialog');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
});

test('install, place first, and delete', async ({ page }) => {
  await bootApp(page);
  const calls = await stubSpeech(page);
  await openSettings(page);
  const speech = settings(page);

  await speech.getByRole('button', { name: 'インストール…' }).click();
  await expect(confirm(page).getByText('359 MB をこのマシンにダウンロード')).toBeVisible();
  await confirm(page).getByRole('button', { name: 'キャンセル' }).click();
  expect(calls).toEqual([]);

  await speech.getByRole('button', { name: 'インストール…' }).click();
  await confirm(page).getByRole('button', { name: 'ダウンロード' }).click();
  await expect(speech.getByRole('progressbar')).toBeVisible();
  await expect(speech.getByRole('button', { name: '削除…' })).toBeVisible();
  // Installed is not placed: Groq still leads, Haas only stands in.
  await expectOrder(page, ['1. Groq', '2. Haas', 'カスタムサーバー']);

  await speech.getByRole('button', { name: 'Haas を上へ' }).click();
  // First, and still handing a failure on to Groq.
  await expectOrder(page, ['1. Haas', '2. Groq', 'カスタムサーバー']);
  await expect(speech.getByText('音声はこのマシンの外に出ません。')).toHaveCount(0);

  await speech.getByRole('switch', { name: '失敗したら予備に切り替える' }).click();
  await expectOrder(page, ['1. Haas', 'Groq', 'カスタムサーバー']);
  await expect(speech.getByText('音声はこのマシンの外に出ません。')).toBeVisible();

  await speech.getByRole('button', { name: '削除…' }).click();
  await confirm(page).getByRole('button', { name: '削除' }).click();
  await expect(speech.getByRole('button', { name: 'インストール…' })).toBeVisible();
  // Its place is kept; passed over until it is installed again.
  await expectOrder(page, ['Haas', '1. Groq', 'カスタムサーバー']);
  await expect(speech.getByText('音声はこのマシンの外に出ません。')).toHaveCount(0);
  expect(calls).toEqual(['POST', 'order local groq custom', 'fallback off', 'DELETE']);
});

test('the Haas row names the version, and leaves out what the server did not say', async ({ page }) => {
  await bootApp(page);
  const options: Parameters<typeof stubSpeech>[1] = { version: { model: 'haas-ja-v1.5', engine: '0.20.0' } };
  await stubSpeech(page, options);
  await openSettings(page);
  const haas = destinations(page).getByRole('listitem', { name: 'Haas' });
  await expect(haas.getByText('haas-ja-v1.5 · speech.cpp 0.20.0', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  if (test.info().project.name === 'responsive-mobile') {
    // Too narrow for one line: the engine keeps its number beside it.
    await page.setViewportSize({ width: 360, height: 740 });
    const lines = await haas.getByText('speech.cpp').evaluate((el) => {
      const text = el.firstChild as Text;
      const range = document.createRange();
      range.setStart(text, text.data.indexOf('speech.cpp'));
      range.setEnd(text, text.length);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    expect(lines).toBe(1);
  }

  options.version = { model: 'haas-ja-v1.0' };
  await page.reload();
  await openSettings(page);
  await expect(haas.getByText('haas-ja-v1.0', { exact: true })).toBeVisible();

  options.version = undefined;
  await page.reload();
  await openSettings(page);
  await expect(haas.getByText('日本語だけ')).toBeVisible();
  await expect(haas.getByText(/haas-ja|speech\.cpp|undefined/)).toHaveCount(0);
});

test('two quick presses move a row twice', async ({ page }) => {
  await bootApp(page);
  const calls = await stubSpeech(page, { installed: true, url: 'https://mybox.example/v1' });
  await openSettings(page);
  await settings(page).getByRole('button', { name: 'Groq を上へ' }).dblclick();
  await expectOrder(page, ['1. Groq', '2. カスタムサーバー', '3. Haas']);
  expect(calls).toEqual(['order custom groq local', 'order groq custom local']);
});

test('the arrows arrange every transcriber, and each is tried in that order', async ({ page }) => {
  await bootApp(page);
  const calls = await stubSpeech(page, { installed: true, url: 'https://mybox.example/v1' });
  await openSettings(page);
  const speech = settings(page);

  await expectOrder(page, ['1. カスタムサーバー', '2. Haas', '3. Groq']);
  await expect(speech.getByText('https://mybox.example/v1')).toBeVisible();
  await expect(speech.getByRole('button', { name: 'カスタムサーバー を上へ' })).toBeDisabled();
  await expect(speech.getByRole('button', { name: 'Groq を下へ' })).toBeDisabled();

  await speech.getByRole('button', { name: 'Groq を上へ' }).click();
  await expectOrder(page, ['1. カスタムサーバー', '2. Groq', '3. Haas']);
  await speech.getByRole('button', { name: 'Groq を上へ' }).click();
  await expectOrder(page, ['1. Groq', '2. カスタムサーバー', '3. Haas']);
  await speech.getByRole('button', { name: 'カスタムサーバー を下へ' }).click();
  await expectOrder(page, ['1. Groq', '2. Haas', '3. カスタムサーバー']);
  expect(calls).toEqual(['order custom groq local', 'order groq custom local', 'order groq local custom']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('a custom server is set where it is shown and removed here, and the fallback switched', async ({ page }) => {
  await bootApp(page);
  const calls = await stubSpeech(page, { installed: true });
  await openSettings(page);
  const speech = settings(page);
  const sheet = page.getByRole('dialog', { name: 'カスタムサーバー' });
  const urlField = sheet.getByRole('textbox', { name: 'URL' });
  const save = sheet.getByRole('button', { name: '保存' });

  await expectOrder(page, ['1. Groq', '2. Haas', 'カスタムサーバー']);
  await speech.getByRole('button', { name: '設定…' }).click();
  await urlField.fill('ftp://mybox.example');
  await save.click();
  await expect(sheet.getByText('http:// か https:// で始まる URL を入力してください。')).toBeVisible();
  expect(calls).toEqual([]);

  await urlField.fill('https://mybox.example/v1');
  await sheet.getByRole('textbox', { name: 'モデル名（サーバーが求める名前）' }).fill('whisper-1');
  await save.click();
  await expect(sheet).toHaveCount(0);
  await expectOrder(page, ['1. Groq', '2. Haas', '3. カスタムサーバー']);

  await speech.getByRole('switch', { name: '失敗したら予備に切り替える' }).click();
  await expectOrder(page, ['1. Groq', 'Haas', 'カスタムサーバー']);

  await speech.getByRole('button', { name: '変更…' }).click();
  await sheet.getByRole('button', { name: '削除' }).click();
  await expect(sheet).toHaveCount(0);
  // Its place is kept for when a server is set up again.
  await expectOrder(page, ['1. Groq', 'Haas', 'カスタムサーバー']);
  await speech.getByRole('button', { name: '設定…' }).click();
  await expect(urlField).toHaveValue('');
  expect(calls).toEqual([
    'endpoint {"sttEndpointUrl":"https://mybox.example/v1","sttEndpointModel":"whisper-1"}',
    'order groq local custom',
    'fallback off',
    'endpoint {"sttEndpointUrl":null,"sttEndpointModel":null,"sttEndpointKey":null}',
  ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('Groq without a key is left out beside a custom server', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { installed: true, url: 'https://mybox.example/v1', groqKey: false });
  await openSettings(page);
  // Listed, so the missing key can be seen, and placed, but not tried.
  await expectOrder(page, ['1. カスタムサーバー', '2. Haas', 'Groq']);
  await settings(page).getByRole('button', { name: 'Groq を上へ' }).click();
  await expectOrder(page, ['1. カスタムサーバー', 'Groq', '2. Haas']);
});

test('nothing set up says so', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { groqKey: false });
  await openSettings(page);
  await expect(settings(page).getByText('Groq のキーが未設定です')).toBeVisible();
});

test('Haas carrying speech for a Groq with no key is not called nothing', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { installed: true, groqKey: false });
  await openSettings(page);
  await expectOrder(page, ['Groq', '1. Haas', 'カスタムサーバー']);
  await expect(settings(page).getByText('Groq のキーが未設定です')).toHaveCount(0);
});

test('Haas deleted by hand stays first with the fallback off, until removed here', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { installed: false, gone: true });
  await openSettings(page);
  const speech = settings(page);
  await expectOrder(page, ['1. Haas', 'Groq', 'カスタムサーバー']);
  await expect(speech.getByRole('alert').getByText(/Haas のファイルが見つからないため、音声を送っていません/)).toBeVisible();
  await expect(speech.getByText('音声はこのマシンの外に出ません。')).toHaveCount(0);
  // With the fallback on, an engine that is not there is passed over.
  await speech.getByRole('switch', { name: '失敗したら予備に切り替える' }).click();
  await expectOrder(page, ['Haas', '1. Groq', 'カスタムサーバー']);
  await expect(speech.getByText(/Haas のファイルが見つからない/)).toHaveCount(0);
});

test('no engine is offered where it does not run', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { supported: false });
  await openSettings(page);
  await expect(settings(page).getByRole('switch', { name: '話し終えたら自動で送信' })).toBeVisible();
  await expect(destinations(page).getByRole('listitem')).toHaveCount(2);
  // Not in the list, and not in a sentence pointing at it either.
  await expect(settings(page).getByText('Haas')).toHaveCount(0);
});

test('with no engine and no Groq key, the advice names only what can run', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { supported: false, groqKey: false });
  await openSettings(page);
  await expect(settings(page).getByText('Groq のキーが未設定です')).toBeVisible();
  await expect(settings(page).getByText('Haas')).toHaveCount(0);
});

test('sending by itself is off until chosen, and is remembered', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page);
  await openSettings(page);
  const speech = settings(page);
  const silence = speech.getByRole('group', { name: '話し終わりとみなす無音' });

  const autoSend = speech.getByRole('switch', { name: '話し終えたら自動で送信' });
  await expect(autoSend).toHaveAttribute('aria-checked', 'false');
  await expect(silence).toHaveCount(0);
  await autoSend.click();
  await expect(silence.getByRole('button', { name: '2 秒' })).toHaveAttribute('aria-pressed', 'true');
  await silence.getByRole('button', { name: '3 秒' }).click();

  expect(await page.evaluate(() => localStorage.getItem('hrdle-voice-auto-send'))).toBe(
    '{"enabled":true,"silenceMs":3000,"continuous":false}',
  );

  const keepGoing = speech.getByRole('switch', { name: '続けて話す（連続会話）' });
  await expect(speech.getByText('停止ボタンを押すまで')).toHaveCount(0);
  await keepGoing.click();
  await expect(speech.getByText('停止ボタンを押すまで')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('hrdle-voice-auto-send'))).toContain('"continuous":true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
