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
  const group = page.getByRole('radiogroup', { name: 'エージェントのいるペイン' }).or(page.getByRole('group', { name: 'エージェントのいるペイン' })).first();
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

test('a choice stored under the key that named the session is kept and moved', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('hrdle-pane-conv-mode:local:demo:%1', '1');
  });
  await bootApp(page, { sessions: [session('claude')] });
  await expect(chat(page)).toBeVisible();
  const stored = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.includes('pane-conv-mode')));
  await expect.poll(stored).toEqual([['hrdle-pane-conv-mode:local:%1', '1']]);
  // Read before it was moved, the choice would have given way to the terminal by now.
  await expect(chat(page)).toBeVisible();
  await page.reload();
  await expect(chat(page)).toBeVisible();
});

/** A pane whose list the spec sends: returns what sends the next one. */
async function bootListed(page: Page, sessions: object[]) {
  // One per server and one for the terminals: the list comes over either.
  const sockets: WebSocketRoute[] = [];
  let now = sessions;
  await page.routeWebSocket('**/ws/**', (ws) => {
    sockets.push(ws);
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: now }));
  });
  await bootApp(page, { sessions, ownsWebSocket: true });
  return async (next: object[]) => {
    now = next;
    for (const ws of sockets) ws.send(JSON.stringify({ type: 'sessions-updated', sessions: next }));
    await page.waitForTimeout(500);
  };
}

const terminal = (page: Page) => page.locator('.xterm').first();
const inTerminal = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('.xterm'));

test('a shell has no chat to open, and opens it once an agent runs there', async ({ page }) => {
  await chatFirst(page);
  const list = await bootListed(page, [session(undefined)]);
  await expect(terminal(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(chat(page)).toHaveCount(0);
  await list([session('claude')]);
  await expect(chat(page)).toBeVisible();
});

test('an agent starting under someone typing leaves them the terminal, until the pane is opened again', async ({ page }, info) => {
  await chatFirst(page);
  const list = await bootListed(page, [session(undefined)]);
  await terminal(page).click();
  await page.keyboard.type('claude');
  expect(await inTerminal(page)).toBe(true);
  await list([session('claude')]);
  await expect(chat(page)).toHaveCount(0);
  expect(await inTerminal(page)).toBe(true);
  await page.keyboard.type('yes');
  // Neither the next list, nor the agent stopping and starting, takes it either.
  for (const next of ['claude', undefined, 'claude']) {
    await list([session(next)]);
    await expect(chat(page)).toHaveCount(0);
    expect(await inTerminal(page)).toBe(true);
  }
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('pane-conv-mode')))).toEqual([]);

  await page.locator('[data-onboarding="session-list"]').first().click();
  if (info.project.name === 'responsive-mobile') await page.getByText('demo', { exact: true }).filter({ visible: true }).last().click();
  else await page.keyboard.press('Escape');
  await expect(chat(page)).toBeVisible();
});

test('a terminal pressed and not yet typed into is kept as well', async ({ page }) => {
  await chatFirst(page);
  const list = await bootListed(page, [session(undefined)]);
  await terminal(page).click();
  await expect.poll(() => inTerminal(page)).toBe(true);
  await list([session('claude')]);
  await expect(chat(page)).toHaveCount(0);
  expect(await inTerminal(page)).toBe(true);
});

test('a list that says nothing of the blocks changes nothing on screen', async ({ page }) => {
  await chatFirst(page);
  const list = await bootListed(page, [session('claude')]);
  await expect(chat(page)).toBeVisible();
  const field = chat(page).locator('textarea');
  await field.fill('half written');
  await list([session('claude', { blocks: undefined })]);
  await expect(field).toHaveValue('half written');
  await expect(terminal(page)).toBeHidden();
  await list([session('claude')]);
  await expect(field).toHaveValue('half written');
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

  for (const setting of ['chat', 'terminal']) {
    test(`the setting on ${setting}: from the dashboard, to what it was opened over`, async ({ page }) => {
      await page.addInitScript((v) => localStorage.setItem('hrdle-first-view', v), setting);
      await bootApp(page, { sessions: [session('claude')] });
      const under = setting === 'chat' ? chat(page) : terminal(page);
      await expect(under).toBeVisible();
      const title = page.getByRole('heading', { name: 'ダッシュボード' });
      let length = 0;
      for (let i = 0; i < 2; i++) {
        await page.getByTestId('action-block-menu').first().click();
        await page.getByText('ダッシュボード', { exact: true }).last().click();
        await expect(title).toBeVisible();
        const opened = await page.evaluate(() => history.length);
        if (i > 0) expect(opened).toBe(length);
        length = opened;
        await page.goBack();
        await expect(title).toHaveCount(0);
        await expect(under).toBeVisible();
        await expect(list(page)).toHaveCount(0);
        expect(await page.evaluate(() => history.length)).toBe(length);
      }
      expect(await stored(page)).toEqual([]);
    });
  }

  test('from the dashboard opened in the list, to the list', async ({ page }) => {
    await bootApp(page, { sessions: [session('claude')] });
    await page.locator('[data-onboarding="session-list"]').first().click();
    await expect(list(page)).toBeVisible();
    await page.getByRole('button', { name: 'ダッシュボード' }).filter({ visible: true }).first().click();
    const title = page.getByRole('heading', { name: 'ダッシュボード' });
    await expect(title).toBeVisible();
    await page.goBack();
    await expect(title).toHaveCount(0);
    await expect(list(page)).toBeVisible();
  });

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
