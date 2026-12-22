import { type Page, type WebSocketRoute, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/**
 * Settings say whether a pane with an agent opens on its chat or its terminal,
 * until someone switches that pane. Terminal unless told otherwise.
 */

const at = '2026-01-01T00:00:00.000Z';
const session = (agent: string | undefined, extra: object = {}) => {
  const pane = { blockId: '%1', isActive: true, currentCommand: agent ?? 'zsh', currentPath: '/home/dev/project', ...(agent ? { agent, agentSessionId: 'sess-1' } : {}) };
  return { createdAt: at, lastAccessedAt: at, state: 'idle', id: 'demo', name: 'demo', currentPath: '/home/dev/project', ...(agent ? { agent, agentSessionId: 'sess-1' } : {}), blocks: [pane], ...extra };
};
const chat = (page: Page) => page.getByTestId('chat-composer');
const chatFirst = (page: Page) => page.addInitScript(() => localStorage.setItem('hrdle-first-view', 'chat'));

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
});

test('an agent opens on its terminal until Settings say chat, at once and after a reload', async ({ page }, info) => {
  await bootApp(page, { sessions: [session('claude')] });
  await expect(page.locator('.xterm').first()).toBeVisible();
  await expect(chat(page)).toHaveCount(0);

  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.getByRole('button', { name: '設定' }).first().click();
  if (info.project.name === 'responsive-mobile') await page.getByRole('button', { name: /^表示/ }).click();
  const group = page.getByRole('radiogroup', { name: '最初の表示' }).or(page.getByRole('group', { name: '最初の表示' })).first();
  await group.getByText('Chat', { exact: true }).click();
  await page.screenshot({ path: info.outputPath('settings.png') });
  expect(await page.evaluate(() => localStorage.getItem('hrdle-first-view'))).toBe('chat');
  await page.reload();
  await expect(chat(page)).toBeVisible();
});

test('a pane switched to its terminal stays there', async ({ page }) => {
  await chatFirst(page);
  await bootApp(page, { sessions: [session('claude')] });
  await expect(chat(page)).toBeVisible();
  const control = page.getByTestId('action-chat').first();
  await control.getByRole('button', { name: /^Term(inal)?$/ }).click();
  await expect(chat(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.xterm').first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect(chat(page)).toHaveCount(0);
});

test('a pane switched to its chat stays there with the setting on the terminal', async ({ page }) => {
  await bootApp(page, { sessions: [session('claude')] });
  await openChatView(page);
  await expect(chat(page)).toBeVisible();
  await page.reload();
  await expect(chat(page)).toBeVisible();
});

test('a shell has no chat to open, and opens it once an agent runs there', async ({ page }) => {
  await chatFirst(page);
  // One per server and one for the terminals: the list comes over either.
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket('**/ws/**', (ws) => {
    sockets.push(ws);
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session(undefined)] }));
  });
  await bootApp(page, { sessions: [session(undefined)], ownsWebSocket: true });
  await expect(page.locator('.xterm').first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect(chat(page)).toHaveCount(0);
  for (const ws of sockets) ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session('claude')] }));
  await expect(chat(page)).toBeVisible();
});

test('the main opens on its chat whatever the setting', async ({ page }) => {
  await bootApp(page, { sessions: [session('claude', { main: true })] });
  await expect(chat(page)).toBeVisible();
});

test.describe('going back on a phone', () => {
  test.skip(() => test.info().project.name !== 'responsive-mobile', 'the back gesture is the phone\'s');
  const list = (page: Page) => page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first();
  const stored = (page: Page) =>
    page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('pane-conv-mode')).map((k) => localStorage.getItem(k)));

  /** Once the screen has put down the entry that going back takes away. */
  const back = async (page: Page) => {
    await expect.poll(() => page.evaluate(() => history.state?.view)).toBe('overlay');
    await page.goBack();
  };

  for (const [name, setting, extra] of [['the setting on chat', 'chat', {}], ['the main', 'terminal', { main: true }]] as const) {
    test(`${name}: to the list, back to the chat, and nothing chosen`, async ({ page }) => {
      await page.addInitScript((v) => localStorage.setItem('hrdle-first-view', v), setting);
      await bootApp(page, { sessions: [session('claude', extra)] });
      await expect(chat(page)).toBeVisible();
      await back(page);
      await expect(list(page)).toBeVisible();
      expect(await stored(page)).toEqual([]);
      await back(page);
      await expect(list(page)).toHaveCount(0);
      await expect(chat(page)).toBeVisible();
      await back(page);
      await expect(list(page)).toBeVisible();
      await page.reload();
      await expect(chat(page)).toBeVisible();
    });
  }

  test('the setting on the terminal: a chat switched to goes back to the terminal', async ({ page }) => {
    await bootApp(page, { sessions: [session('claude')] });
    await openChatView(page);
    await expect(chat(page)).toBeVisible();
    await back(page);
    await expect(chat(page)).toHaveCount(0);
    await expect(list(page)).toHaveCount(0);
    expect(await stored(page)).toEqual([]);
    await page.reload();
    await expect(page.locator('.xterm').first()).toBeVisible();
    await page.waitForTimeout(500);
    await expect(chat(page)).toHaveCount(0);
  });
});
