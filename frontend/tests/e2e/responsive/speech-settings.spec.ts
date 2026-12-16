import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * Installing the local speech engine from the settings screen: nothing is
 * downloaded before the size has been shown and agreed to, and nothing moves
 * speech there but choosing it.
 */

const SIZES = { downloadBytes: 359_000_000, installedBytes: 363_000_000, memoryBytes: 600_000_000 };

/** A server whose download takes two polls. */
async function stubSpeech(page: Page, options: { supported?: boolean } = {}) {
  const calls: string[] = [];
  let polls = -1;
  let installed = false;
  let provider = 'groq';

  await page.route('**/api/glasses/local-stt**', async (route) => {
    const method = route.request().method();
    if (method !== 'GET') calls.push(method);
    if (method === 'POST') polls = 2;
    if (method === 'DELETE') {
      installed = false;
      provider = 'groq';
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
      provider = route.request().postDataJSON().sttProvider;
      calls.push(`choose ${provider}`);
    }
    await route.fulfill({
      json: {
        sttEndpoint: { provider, url: null, providers: ['groq', 'custom', ...(installed ? ['local'] : [])] },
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
  await expect(speech.getByText('359 MB をこのサーバーにダウンロード')).toBeVisible();
  await speech.getByRole('button', { name: 'キャンセル' }).click();
  expect(calls).toEqual([]);

  await speech.getByRole('button', { name: 'インストール' }).click();
  await speech.getByRole('button', { name: 'ダウンロード' }).click();
  await expect(speech.getByRole('progressbar')).toBeVisible();
  await expect(speech.getByRole('button', { name: '削除' })).toBeVisible();
  // Installed is not chosen.
  await expect(speech.getByRole('button', { name: 'Groq' })).toHaveAttribute('aria-pressed', 'true');

  await speech.getByRole('button', { name: 'このマシン' }).click();
  await expect(speech.getByRole('button', { name: 'このマシン' })).toHaveAttribute('aria-pressed', 'true');

  await speech.getByRole('button', { name: '削除' }).click();
  await speech.getByRole('button', { name: '削除' }).click();
  await expect(speech.getByRole('button', { name: 'インストール' })).toBeVisible();
  expect(calls).toEqual(['POST', 'choose local', 'DELETE']);
});

test('nothing is offered where the engine does not run', async ({ page }) => {
  await bootApp(page);
  await stubSpeech(page, { supported: false });
  await openSettings(page);
  await expect(page.getByRole('heading', { name: '表示' })).toBeVisible();
  await expect(section(page)).toHaveCount(0);
});
