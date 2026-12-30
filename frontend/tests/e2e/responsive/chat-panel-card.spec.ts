import { expect, type Page, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView, showConversation } from './fixtures';

/** A panel the agent drew on its screen, driven from the chat by finger. */

const TASK = [
  'Rerun the failed job once the run ends, then report results',
  'shell',
  '',
  'Status:   running',
  'Runtime:  1h 32m 11s',
  ...Array.from({ length: 14 }, (_, i) => `Command:  gh run view --json status,conclusion --job ${i}`),
  '',
  'Output',
  ...Array.from({ length: 10 }, () => '│ failed to get run: HTTP 404: Not Found (https://api.example.com) │'),
  '',
  '← to go back · Esc/Enter/Space to close · x to stop',
];

const card = (page: Page) => page.getByTestId('chat-panel');
const field = (page: Page) => page.getByTestId('chat-composer').locator('textarea');

async function openPanel(page: Page, size?: { width: number; height: number }) {
  const keys: string[] = [];
  let lines: string[] | null = null;
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  if (size) await page.setViewportSize(size);
  await bootApp(page, { withAgentPane: true });
  await page.route('**/blocks/**/question', (r) => r.fulfill({ json: { status: 'not-blocked' } }));
  await page.route('**/blocks/**/panel', (r) => r.fulfill({ json: { panel: lines && { lines } } }));
  await page.route('**/blocks/**/prompt', (r) => {
    lines = TASK;
    return r.fulfill({ json: {} });
  });
  await page.route('**/blocks/**/keys', (r) => {
    keys.push(...r.request().postDataJSON().keys);
    if (keys.at(-1) === 'esc') lines = null;
    return r.fulfill({ json: { ok: true } });
  });
  await openChatView(page);
  await showConversation(
    page,
    Array.from({ length: 20 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 ? 'assistant' : 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      content: `turn ${i} ${'words '.repeat(20)}`,
    })) as ConversationMessage[],
  );
  await field(page).fill('/tasks ');
  await page.getByTestId('chat-composer').getByRole('button', { name: '送信', exact: true }).click();
  await expect(card(page)).toBeVisible();
  return keys;
}

for (const size of [undefined, { width: 390, height: 844 }, { width: 344, height: 882 }, { width: 844, height: 390 }])
  test(`every key is a finger wide, apart from the next, and on screen${size ? ` at ${size.width}x${size.height}` : ''}`, async ({ page }) => {
    await openPanel(page, size);
    const frame = await card(page).boundingBox();
    if (!frame) throw new Error('no card');
    const buttons = card(page).getByRole('button');
    await expect(buttons).toHaveCount(8);
    const boxes = await Promise.all((await buttons.all()).map(async (b) => (await b.boundingBox())!));
    for (const [i, a] of boxes.entries()) {
      expect(Math.min(a.width, a.height)).toBeGreaterThanOrEqual(44);
      expect(a.x + a.width).toBeLessThanOrEqual(frame.x + frame.width);
      expect(a.y + a.height).toBeLessThanOrEqual(frame.y + frame.height);
      for (const b of boxes.slice(i + 1)) {
        const x = Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width);
        const y = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height);
        expect(Math.max(x, y)).toBeGreaterThanOrEqual(6);
      }
    }
    expect(frame.height).toBeLessThanOrEqual(page.viewportSize()!.height * 0.45 + 1);
  });

test('folding makes room and sends nothing; each key sends its own', async ({ page }) => {
  const keys = await openPanel(page);
  const fold = card(page).getByRole('button', { name: 'Claude Code の画面' });
  const open = (await card(page).boundingBox())!.height;
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  expect((await card(page).boundingBox())!.height).toBeLessThan(open / 2);
  // Still folded once the panel has been read again.
  await page.waitForTimeout(2500);
  await expect(card(page).getByRole('button')).toHaveCount(2);
  expect(keys).toEqual([]);
  await fold.click();
  for (const name of ['左（←）', '上（↑）', '下（↓）', '右（→）', '決定', 'このタスクを止める', '閉じる'])
    await card(page).getByRole('button', { name, exact: true }).click();
  await expect(card(page)).toBeHidden();
  expect(keys).toEqual(['left', 'up', 'down', 'right', 'enter', 'x', 'esc']);
});

test('with the keyboard up, the keys and the field are both in view', async ({ page }, info) => {
  test.skip(info.project.name !== 'responsive-mobile', "a phone's keyboard is in the composer");
  await openPanel(page, { width: 390, height: 844 });
  await field(page).tap();
  await expect(page.locator('[data-soft-keyboard]')).toBeVisible();
  await expect(field(page)).toBeInViewport({ ratio: 1 });
  for (const b of await card(page).getByRole('button').all()) await expect(b).toBeInViewport({ ratio: 1 });
});
