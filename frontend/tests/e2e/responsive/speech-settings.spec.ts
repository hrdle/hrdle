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
}

const section = (page: Page) =>
  page.locator('section', { has: page.getByRole('heading', { name: '音声入力' }) });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
});

test('install, choose, and delete', async ({ page }) => {
  await bootApp(page);
  const calls = await stubSpeech(page);
  await openSettings(page);
  const speech = section(page);

  await speech.getByRole('button', { name: 'インストール' }).click();
  await expect(speech.getByText('359 MB をこのマシンにダウンロード')).toBeVisible();
  await speech.getByRole('button', { name: 'キャンセル' }).click();
  expect(calls).toEqual([]);

  await speech.getByRole('button', { name: 'インストール' }).click();
  await speech.getByRole('button', { name: 'ダウンロード' }).click();
  await expect(speech.getByRole('progressbar')).toBeVisible();
  await expect(speech.getByRole('button', { name: '削除' })).toBeVisible();
  // Installed is not chosen.
  await expect(speech.getByRole('button', { name: 'Groq' })).toHaveAttribute('aria-pressed', 'true');
  await expect(speech.getByText('音声を Groq に送って文字にします。')).toBeVisible();

  await speech.getByRole('button', { name: 'Haas', exact: true }).click();
  await expect(speech.getByRole('button', { name: 'Haas', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(speech.getByText('音声はこのマシンの外に出ません。')).toBeVisible();

  await speech.getByRole('button', { name: '削除' }).click();
  await speech.getByRole('button', { name: '削除' }).click();
  await expect(speech.getByRole('button', { name: 'インストール' })).toBeVisible();
  expect(calls).toEqual(['POST', 'choose local', 'DELETE']);
});

test('a custom server stands beside Groq and Haas, each under its own name', async ({ page }) => {
  await bootApp(page);
  const calls = await stubSpeech(page, { installed: true, url: 'https://mybox.example/v1' });
  await openSettings(page);
  const speech = section(page);

  await expect(speech.getByText('音声を mybox に送って文字にします。失敗したときは Groq に送ります。')).toBeVisible();
  await speech.getByRole('button', { name: 'Groq' }).click();
  await expect(speech.getByText('音声を Groq に送って文字にします。失敗したときは mybox に送ります。')).toBeVisible();
  await speech.getByRole('button', { name: 'Haas', exact: true }).click();
  await expect(speech.getByText('音声はこのマシンの外に出ません。')).toBeVisible();
  await speech.getByRole('button', { name: 'カスタムサーバー' }).click();
  expect(calls).toEqual(['choose groq', 'choose local', 'choose custom']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('a custom server is set and removed here, and the fallback switched', async ({ page }) => {
  await bootApp(page);
  const calls = await stubSpeech(page, { installed: true });
  await openSettings(page);
  const speech = section(page);
  const urlField = speech.getByRole('textbox', { name: 'URL' });
  const save = speech.getByRole('button', { name: '保存' });

  await urlField.fill('ftp://mybox.example');
  await save.click();
  await expect(speech.getByText('http:// か https:// で始まる URL を入力してください。')).toBeVisible();
  expect(calls).toEqual([]);

  await urlField.fill('https://mybox.example/v1');
  await speech.getByRole('textbox', { name: 'モデル名（サーバーが求める名前）' }).fill('whisper-1');
  await save.click();
  await expect(speech.getByText('音声を Groq に送って文字にします。失敗したときは mybox に送ります。')).toBeVisible();
  await expect(speech.getByRole('button', { name: 'カスタムサーバー' })).toBeVisible();

  await speech.getByRole('group', { name: '失敗したら予備に切り替える' }).getByRole('button', { name: 'オフ' }).click();
  await expect(speech.getByText('音声を Groq に送って文字にします。', { exact: true })).toBeVisible();

  await speech.getByRole('button', { name: 'カスタムサーバー' }).click();
  await speech.getByRole('button', { name: '削除' }).first().click();
  await expect(speech.getByRole('button', { name: 'カスタムサーバー' })).toHaveCount(0);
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
  await expect(section(page).getByRole('button', { name: 'カスタムサーバー' })).toBeVisible();
  await expect(section(page).getByRole('button', { name: 'Groq' })).toHaveCount(0);
});

test('nothing set up says so', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { installed: true, groqKey: false });
  await openSettings(page);
  await expect(section(page).getByText('Groq のキーが未設定です')).toBeVisible();
});

test('no engine is offered where it does not run', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { supported: false });
  await openSettings(page);
  await expect(section(page).getByRole('group', { name: '話し終えたら自動で送信' })).toBeVisible();
  await expect(section(page).getByText('Haas')).toHaveCount(0);
});

test('sending by itself is off until chosen, and is remembered', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page);
  await openSettings(page);
  const speech = section(page);
  const silence = speech.getByRole('group', { name: '話し終わりとみなす無音' });

  const autoSend = speech.getByRole('group', { name: '話し終えたら自動で送信' });
  await expect(autoSend.getByRole('button', { name: 'オフ' })).toHaveAttribute('aria-pressed', 'true');
  await expect(silence).toHaveCount(0);
  await autoSend.getByRole('button', { name: 'オン', exact: true }).click();
  await expect(silence.getByRole('button', { name: '2 秒' })).toHaveAttribute('aria-pressed', 'true');
  await silence.getByRole('button', { name: '3 秒' }).click();

  expect(await page.evaluate(() => localStorage.getItem('hrdle-voice-auto-send'))).toBe(
    '{"enabled":true,"silenceMs":3000,"continuous":false}',
  );

  const keepGoing = speech.getByRole('group', { name: '続けて話す（連続会話）' });
  await expect(speech.getByText('停止ボタンを押すまで')).toHaveCount(0);
  await keepGoing.getByRole('button', { name: 'オン' }).click();
  await expect(speech.getByText('停止ボタンを押すまで')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('hrdle-voice-auto-send'))).toContain('"continuous":true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
