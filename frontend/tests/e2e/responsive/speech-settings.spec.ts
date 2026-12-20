import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * Installing the local speech engine from the settings screen: nothing is
 * downloaded before the size has been shown and agreed to, and nothing moves
 * speech there but choosing it.
 */

const SIZES = { downloadBytes: 359_000_000, installedBytes: 363_000_000, memoryBytes: 600_000_000 };

/** A server whose download takes two polls. */
async function stubSpeech(
  page: Page,
  options: { supported?: boolean; installed?: boolean; url?: string; groqKey?: boolean } = {},
) {
  const calls: string[] = [];
  let polls = -1;
  let installed = options.installed ?? false;
  let url = options.url;
  let external = url ? 'custom' : 'groq';
  let provider: string = external;
  let fallback = true;

  await page.route('**/api/glasses/local-stt**', async (route) => {
    const method = route.request().method();
    if (method !== 'GET') calls.push(method);
    if (method === 'POST') polls = 2;
    if (method === 'DELETE') {
      installed = false;
      provider = external;
    }
    if (method === 'GET' && polls >= 0 && polls-- === 0) installed = true;
    await route.fulfill({
      json: {
        supported: options.supported ?? true,
        installed,
        ...SIZES,
        ...(polls >= 0 ? { installing: { receivedBytes: 100_000_000, totalBytes: SIZES.downloadBytes } } : {}),
      },
    });
  });
  await page.route('**/api/glasses/settings', async (route) => {
    if (route.request().method() === 'PUT') {
      const patch = route.request().postDataJSON();
      if ('sttEndpointUrl' in patch) {
        url = patch.sttEndpointUrl ?? undefined;
        external = url ? 'custom' : 'groq';
        calls.push(`endpoint ${JSON.stringify(patch)}`);
      }
      if ('sttFallback' in patch) {
        fallback = patch.sttFallback === 'on';
        calls.push(`fallback ${patch.sttFallback}`);
      }
      if ('sttProvider' in patch) {
        provider = patch.sttProvider ?? external;
        calls.push(`choose ${patch.sttProvider}`);
      }
    }
    const names = [...(options.groqKey === false ? [] : ['Groq']), ...(url ? ['mybox'] : [])];
    if (provider === 'custom') names.reverse();
    await route.fulfill({
      json: {
        hasApiKey: options.groqKey ?? true,
        hasEndpointKey: false,
        sttEndpoint: {
          provider,
          url: url ?? null,
          model: null,
          fallback,
          providers: ['groq', 'custom', ...(installed ? ['local'] : [])],
          route: provider === 'local' ? ['Haas'] : fallback ? names : names.slice(0, 1),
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

test('install, choose, and delete', async ({ page }) => {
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
  // Installed is not chosen: Groq still leads, Haas only stands in.
  await expectOrder(page, ['1. Groq', '2. Haas', 'カスタムサーバー']);

  await speech.getByRole('button', { name: 'Haas を最初に試す' }).click();
  await expectOrder(page, ['1. Haas', 'Groq', 'カスタムサーバー']);
  await expect(speech.getByText('音声はこのマシンの外に出ません。')).toBeVisible();

  await speech.getByRole('button', { name: '削除…' }).click();
  await confirm(page).getByRole('button', { name: '削除' }).click();
  await expect(speech.getByRole('button', { name: 'インストール…' })).toBeVisible();
  expect(calls).toEqual(['POST', 'choose local', 'DELETE']);
});

test('a custom server stands beside Groq and Haas, each under its own name', async ({ page }) => {
  await bootApp(page);
  const calls = await stubSpeech(page, { installed: true, url: 'https://mybox.example/v1' });
  await openSettings(page);
  const speech = settings(page);

  await expectOrder(page, ['1. カスタムサーバー', '2. Haas', '3. Groq']);
  await expect(speech.getByText('https://mybox.example/v1')).toBeVisible();
  await speech.getByRole('button', { name: 'Groq を最初に試す' }).click();
  await expectOrder(page, ['1. Groq', '2. Haas', '3. カスタムサーバー']);
  await speech.getByRole('button', { name: 'Haas を最初に試す' }).click();
  await expectOrder(page, ['1. Haas', 'カスタムサーバー', 'Groq']);
  await expect(speech.getByText('音声はこのマシンの外に出ません。')).toBeVisible();
  await speech.getByRole('button', { name: 'カスタムサーバー を最初に試す' }).click();
  expect(calls).toEqual(['choose groq', 'choose local', 'choose custom']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('a custom server is set and removed here, and the fallback switched', async ({ page }) => {
  await bootApp(page);
  const calls = await stubSpeech(page, { installed: true });
  await openSettings(page);
  const speech = settings(page);
  const sheet = page.getByRole('dialog', { name: 'カスタムサーバー' });
  const urlField = sheet.getByRole('textbox', { name: 'URL' });
  const save = sheet.getByRole('button', { name: '保存' });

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
  await expect(speech.getByRole('button', { name: 'カスタムサーバー を最初に試す' })).toBeVisible();

  await speech.getByRole('switch', { name: '失敗したら予備に切り替える' }).click();
  await expectOrder(page, ['1. Groq', 'Haas', 'カスタムサーバー']);

  await speech.getByRole('button', { name: 'カスタムサーバー を最初に試す' }).click();
  await expectOrder(page, ['1. カスタムサーバー', 'Haas', 'Groq']);
  await speech.getByRole('button', { name: '変更…' }).click();
  await sheet.getByRole('button', { name: '削除' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(speech.getByRole('button', { name: 'カスタムサーバー を最初に試す' })).toHaveCount(0);
  await speech.getByRole('button', { name: '設定…' }).click();
  await expect(urlField).toHaveValue('');
  expect(calls).toEqual([
    'endpoint {"sttEndpointUrl":"https://mybox.example/v1","sttEndpointModel":"whisper-1"}',
    'fallback off',
    'choose custom',
    'endpoint {"sttEndpointUrl":null,"sttEndpointModel":null,"sttEndpointKey":null,"sttProvider":null}',
    'choose null',
  ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('Groq without a key is left out beside a custom server', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { installed: true, url: 'https://mybox.example/v1', groqKey: false });
  await openSettings(page);
  // Listed, so the missing key can be seen, but neither tried nor choosable.
  await expectOrder(page, ['1. カスタムサーバー', '2. Haas', 'Groq']);
  await expect(settings(page).getByRole('button', { name: 'Groq を最初に試す' })).toHaveCount(0);
});

test('nothing set up says so', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { installed: true, groqKey: false });
  await openSettings(page);
  await expect(settings(page).getByText('Groq のキーが未設定です')).toBeVisible();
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
