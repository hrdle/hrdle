import { expect, type Page, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView } from './fixtures';

/**
 * The chat of a thread agent (Codex and the like), which is asked for over
 * HTTP: it opens on the conversation's end, reads what is above as the reader
 * gets there, and then asks only for what changed.
 */

const THREAD = 'thread-1';
const SESSION = {
  id: 'demo',
  name: 'demo',
  instanceId: 'demo-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastAccessedAt: '2026-01-01T00:00:00.000Z',
  state: 'idle',
  currentPath: '/home/dev/project',
  agent: 'codex',
  agentSessionId: THREAD,
  blocks: [{ blockId: '%1', isActive: true, agent: 'codex', agentSessionId: THREAD, currentPath: '/home/dev/project' }],
};
const PAGE = 40;

const message = (i: number): ConversationMessage => ({
  id: `m${i}`,
  role: i % 2 ? 'assistant' : 'user',
  content: `Message ${i}. ${'A few more words to fill the line. '.repeat(i % 5)}`,
});

/** Answers as the server does, in parts or, as an older one, whole. */
async function serve(page: Page, count: number, { whole = false } = {}) {
  const server = {
    messages: Array.from({ length: count }, (_, i) => message(i)),
    asked: [] as string[],
    out: 0,
    most: 0,
    delay: 0,
    down: false,
  };
  const top = Math.max(0, count - PAGE);
  await page.route(`**/api/conversations/${THREAD}?**`, async (route) => {
    const q = new URL(route.request().url()).searchParams;
    const kind = ['since', 'before', 'page'].find((k) => q.has(k)) ?? 'whole';
    server.asked.push(kind);
    server.most = Math.max(server.most, ++server.out);
    if (server.down) {
      server.out--;
      await route.abort('failed');
      return;
    }
    if (server.delay) await new Promise((r) => setTimeout(r, server.delay));
    const { messages } = server;
    const cursor = String(messages.length);
    const before = Number(q.get('before'));
    const from = Number(q.get('since'));
    const above = (at: number) => (at > 0 ? { older: at } : {});
    const json = whole
      ? { messages }
      : kind === 'before'
        ? { cursor: q.get('cursor'), messages: messages.slice(Math.max(0, before - PAGE), before), ...above(Math.max(0, before - PAGE)) }
        : kind === 'page'
          ? { cursor, reset: true, messages: messages.slice(top), ...above(top) }
          : from === messages.length
            ? { cursor, unchanged: true }
            : { cursor, from: from - top, messages: messages.slice(from) };
    await route.fulfill({ json }).catch(() => {});
    server.out--;
  });
  return server;
}

async function open(page: Page) {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await openChatView(page);
}

const list = (page: Page) => page.getByTestId('conversation-scroll');
const said = (page: Page, i: number) => list(page).getByText(`Message ${i}.`, { exact: false }).first();
const asked = (server: { asked: string[] }, kind: string) => server.asked.filter((k) => k === kind).length;

test('opens on the end, and reads what is above without moving what is on screen', async ({ page }) => {
  await bootApp(page, { sessions: [SESSION] });
  const server = await serve(page, 200);
  await open(page);
  await expect(said(page, 199)).toBeInViewport();
  expect(server.asked[0]).toBe('page');
  expect(asked(server, 'before')).toBe(0);

  const box = (await list(page).boundingBox()) as { x: number; y: number; width: number; height: number };
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  server.delay = 1_500;
  await expect
    .poll(
      async () => {
        await page.mouse.wheel(0, -500);
        return asked(server, 'before');
      },
      { intervals: [60] },
    )
    .toBeGreaterThan(0);
  // What is on screen while the page above is on its way is where it was once it has come.
  // The last turn of the wheel can land after the request it caused.
  const top = () => list(page).evaluate((el) => el.scrollTop);
  await expect
    .poll(async () => {
      const before = await top();
      await page.waitForTimeout(150);
      return (await top()) - before;
    })
    .toBe(0);
  expect(server.out).toBe(1);
  const seen = async () =>
    list(page).evaluate((el) => {
      const at = el.getBoundingClientRect().top;
      const rows = [...el.querySelectorAll('[data-index]')].map((r) => ({ text: r.textContent?.match(/Message \d+\./)?.[0], y: r.getBoundingClientRect().top - at }));
      return rows.find((r) => r.y >= 0);
    });
  const held = await seen();
  expect(held?.text).toBeTruthy();
  await expect.poll(() => server.out).toBe(0);
  await page.waitForTimeout(300);
  const row = list(page).locator('[data-index]').filter({ hasText: held?.text ?? '' }).first();
  const now = ((await row.boundingBox()) as { y: number }).y - box.y;
  expect(Math.abs(now - (held?.y ?? 0))).toBeLessThanOrEqual(1);

  server.delay = 0;
  await expect
    .poll(
      async () => {
        await page.mouse.wheel(0, -2000);
        return said(page, 0).isVisible();
      },
      { intervals: [80], timeout: 15_000 },
    )
    .toBe(true);
  expect(asked(server, 'whole')).toBe(0);
});

test('then asks for what changed, one request at a time', async ({ page }) => {
  await bootApp(page, { sessions: [SESSION] });
  const server = await serve(page, 60);
  await open(page);
  await expect(said(page, 59)).toBeInViewport();
  server.messages.push(message(60), message(61));
  await expect(said(page, 61)).toBeInViewport({ timeout: 8_000 });
  await expect(said(page, 60)).toHaveCount(1);
  // Slower than the poll: the next one waits for it.
  server.delay = 7_000;
  const before = asked(server, 'since');
  await page.waitForTimeout(13_000);
  expect(asked(server, 'since') - before).toBeLessThanOrEqual(3);
  expect(server.most).toBe(1);
  expect(asked(server, 'page')).toBe(1);
});

test('takes the whole conversation from a server that knows no parts', async ({ page }) => {
  await bootApp(page, { sessions: [SESSION] });
  const server = await serve(page, 60, { whole: true });
  await open(page);
  await expect(said(page, 59)).toBeInViewport();
  server.messages.push(message(60));
  await expect(said(page, 60)).toBeInViewport({ timeout: 8_000 });
  expect(asked(server, 'before')).toBe(0);
});

test('a command the agent never records does not stay as sent', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { sessions: [SESSION] });
  const server = await serve(page, 6);
  await open(page);
  const input = page.getByTestId('chat-composer').locator('textarea');
  const pending = page.getByTestId('chat-pending-prompt');
  await input.fill('/status');
  await page.getByTestId('chat-composer').getByRole('button', { name: 'Send', exact: true }).click();
  await expect(pending).toBeVisible();
  await expect(pending).toHaveCount(0, { timeout: 18_000 });
  // A prompt it does record is shown until it is there, and once.
  await input.fill('Message 6');
  await page.getByTestId('chat-composer').getByRole('button', { name: 'Send', exact: true }).click();
  await expect(pending).toBeVisible();
  server.messages.push({ id: 'm6', role: 'user', content: 'Message 6' });
  await expect(pending).toHaveCount(0, { timeout: 8_000 });
  await expect(page.getByText('Message 6', { exact: true })).toHaveCount(1);
});

for (const [what, during] of [
  ['the agent is writing', (server) => server.messages.push({ id: `a${server.messages.length}`, role: 'assistant', content: 'Still going' })],
  ['the conversation cannot be read', (server) => { server.down = true; }],
] as [string, (server: Awaited<ReturnType<typeof serve>>) => void][]) {
  test(`a prompt not recorded yet stays as sent while ${what}, whatever state the pane reports`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
    await bootApp(page, { sessions: [SESSION] });
    const server = await serve(page, 6);
    await open(page);
    await page.getByTestId('chat-composer').locator('textarea').fill('And this');
    await page.getByTestId('chat-composer').getByRole('button', { name: 'Send', exact: true }).click();
    for (let i = 0; i < 6; i++) {
      during(server);
      await page.waitForTimeout(3_000);
    }
    await expect(page.getByTestId('chat-pending-prompt')).toBeVisible();
  });
}
