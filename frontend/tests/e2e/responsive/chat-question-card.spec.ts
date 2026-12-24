import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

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
  await openChatView(page, { timeout: 3000 }).catch(() => {});
  await expect(page.getByTestId('chat-question')).toBeVisible({ timeout: 10_000 });
  return keys;
}

test("a Claude question says how long it has waited and is cancelled with Esc", async ({ page }) => {
  const keys = await open(page, 'claude', 'waiting_input');
  const card = page.getByTestId('chat-question');
  await expect(card).toContainText(/3/);
  await card.getByRole('button', { name: /Esc/ }).click();
  await expect.poll(() => keys).toEqual([{ keys: ['esc'] }]);
  // Until the next read takes the card down, a second Esc would reach whatever the pane does next.
  await expect(card.getByRole('button', { name: /Esc/ })).toBeDisabled();
});

test('the same question asked again after an Esc can be answered', async ({ page }) => {
  await open(page, 'claude', 'waiting_input');
  let asking = true;
  await page.route(/\/question$/, (r) =>
    r.fulfill({ json: asking ? { status: 'question', question: question('claude') } : { status: 'none' } }),
  );
  const card = page.getByTestId('chat-question');
  await card.getByRole('button', { name: /Esc/ }).click();
  asking = false;
  await expect(card).toBeHidden({ timeout: 10_000 });
  // Ids come from the content, so the same question returns under the same id.
  asking = true;
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card.getByRole('button', { name: /users/ })).toBeEnabled();
  await expect(card.getByRole('button', { name: /Esc/ })).toBeEnabled();
});

test('an Esc the pane did not act on lets the card be used again', async ({ page }) => {
  await open(page, 'claude', 'waiting_input');
  const card = page.getByTestId('chat-question');
  await card.getByRole('button', { name: /Esc/ }).click();
  await expect(card.getByRole('button', { name: /Esc/ })).toBeDisabled();
  await expect(card.getByRole('button', { name: /users/ })).toBeEnabled({ timeout: 8_000 });
});

test('an Esc that fails says so in the card', async ({ page }) => {
  await open(page, 'claude', 'waiting_input');
  await page.route(/\/keys$/, (r) => r.fulfill({ status: 409, json: { error: 'boom' } }));
  const card = page.getByTestId('chat-question');
  await card.getByRole('button', { name: /Esc/ }).click();
  await expect(card).toContainText(/(中断できませんでした|Not cancelled): boom/);
  await expect(card).not.toContainText(/(回答できませんでした|Not answered)/);
  await expect(card.getByRole('button', { name: /Esc/ })).toBeEnabled();
});

test('an Esc never answered for says so, and that it may have gone', async ({ page }) => {
  await open(page, 'claude', 'waiting_input');
  await page.route(/\/keys$/, () => {});
  const card = page.getByTestId('chat-question');
  await card.getByRole('button', { name: /Esc/ }).click();
  await expect(card).toContainText(/(応答がありません。届いていることもあるので、画面を確かめてください|No answer\. It may have arrived)/, { timeout: 14_000 });
});

test("another agent's question offers no Esc, and a working pane's time is not its wait", async ({ page }) => {
  // Hermes asks while its pane still reads `processing`.
  const keys = await open(page, 'hermes', 'processing');
  const card = page.getByTestId('chat-question');
  await expect(card.getByRole('button', { name: /Esc/ })).toHaveCount(0);
  await expect(card).not.toContainText(/3/);
  expect(keys).toEqual([]);
});
