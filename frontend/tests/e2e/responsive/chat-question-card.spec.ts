import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

const since = new Date(Date.now() - 3 * 60_000).toISOString();
const at = '2026-01-01T00:00:00.000Z';

const session = (agent: string, indicatorState: string) => ({
  createdAt: at,
  lastAccessedAt: at,
  state: 'idle',
  id: 'demo',
  name: 'demo',
  currentPath: '/home/dev/project',
  agent,
  agentSessionId: 'sess-1',
  blocks: [
    {
      blockId: '%1',
      isActive: true,
      agent,
      agentSessionId: 'sess-1',
      currentCommand: agent,
      indicatorState,
      statusSince: since,
    },
  ],
});

const question = (agent: string) => ({
  questionId: 'q1',
  agent,
  question: 'Which table name?',
  multiSelect: false,
  options: [
    { index: 0, label: 'users' },
    { index: 1, label: 'accounts' },
  ],
});

async function open(page: Page, agent: string, indicatorState: string) {
  const keys: unknown[] = [];
  await bootApp(page, { sessions: [session(agent, indicatorState)] });
  await page.route(/\/question$/, (r) => r.fulfill({ json: { status: 'question', question: question(agent) } }));
  await page.route(/\/keys$/, async (r) => {
    keys.push(r.request().postDataJSON());
    await r.fulfill({ json: { ok: true } });
  });
  await page.getByTestId('action-chat').first().click({ timeout: 3000 }).catch(() => {});
  await expect(page.getByTestId('chat-question')).toBeVisible({ timeout: 10_000 });
  return keys;
}

test("a Claude question says how long it has waited and is cancelled with Esc", async ({ page }) => {
  const keys = await open(page, 'claude', 'waiting_input');
  const card = page.getByTestId('chat-question');
  await expect(card).toContainText(/3/);
  await card.getByRole('button', { name: /Esc/ }).click();
  await expect.poll(() => keys).toEqual([{ keys: ['esc'] }]);
});

test("another agent's question offers no Esc, and a working pane's time is not its wait", async ({ page }) => {
  // Hermes asks while its pane still reads `processing`.
  const keys = await open(page, 'hermes', 'processing');
  const card = page.getByTestId('chat-question');
  await expect(card.getByRole('button', { name: /Esc/ })).toHaveCount(0);
  await expect(card).not.toContainText(/3/);
  expect(keys).toEqual([]);
});
