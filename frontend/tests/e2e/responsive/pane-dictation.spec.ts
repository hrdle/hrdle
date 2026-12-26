import { expect, type Page, test } from '@playwright/test';
import { bootApp, fakeMic, speak } from './fixtures';

/** Dictation into a pane that ends, sends itself and goes on, by the chat's settings. */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const mic = (page: Page) => page.getByTestId('chat-mic');
const ending = (page: Page) => page.getByTestId('voice-ending');
const sending = (page: Page) => page.getByTestId('auto-send-bar');
const strip = (page: Page) => page.getByTestId('conversation-strip');
const PASTED = '\x1b[200~テストを流して\x1b[201~';
const ONCE = { enabled: true, silenceMs: 1500 };
const ON = { ...ONCE, continuous: true };

async function open(page: Page, setting: object, agent = 'claude') {
  const sent: string[] = [];
  const server = { sent, question: { status: 'not-blocked' }, text: 'テストを流して' };
  const session = {
    id: 'demo', name: 'demo', instanceId: 'demo-1', state: 'idle', theme: 'default',
    createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z', currentPath: '/home/dev/project',
    blocks: [{ blockId: '%1', isActive: true, currentCommand: agent || 'zsh', currentPath: '/home/dev/project', ...(agent ? { agent, agentSessionId: 'sess-1' } : {}) }],
  };
  await fakeMic(page);
  await page.addInitScript((setting) => {
    localStorage.setItem('hrdle-voice-auto-send', JSON.stringify(setting));
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
  }, setting);
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe') {
        ws.send(JSON.stringify({ type: 'subscribed', sessionId: 'demo' }));
        ws.send(JSON.stringify({ type: 'layout', sessionId: 'demo', layout: { type: 'leaf', x: 0, y: 0, width: 100, height: 30, blockId: 1 }, zoomedPaneId: null, coverApplied: true }));
      } else if (msg.type === 'input') sent.push(Buffer.from(msg.data, 'base64').toString());
      else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
    });
  });
  await bootApp(page, { sessions: [session], ownsWebSocket: true });
  await page.route('**/api/glasses/stt?**', (route) => route.fulfill({ json: { text: server.text } }));
  await page.route('**/blocks/**/question', (route) => route.fulfill({ json: server.question }));
  await page.route('**/blocks/**/panel', (route) => route.fulfill({ json: { panel: null } }));
  if (test.info().project.name === 'responsive-mobile') await page.getByRole('button', { name: 'キーボードを表示' }).click();
  await expect(kb(page)).toBeVisible();
  await page.waitForTimeout(400);
  return server;
}

async function say(page: Page) {
  await page.waitForTimeout(500);
  await speak(page, true);
  await page.waitForTimeout(900);
  await speak(page, false);
}

test.beforeEach(() => {
  test.skip(test.info().project.name !== 'responsive-mobile', 'where a pane has a microphone');
});

test('silence ends it, and the words go with Enter a moment later', async ({ page }) => {
  const { sent } = await open(page, ONCE);
  const y = async () => (await kb(page).getByRole('button', { name: 'OS のキーボード' }).boundingBox())?.y;
  const before = await y();
  await mic(page).tap();
  await expect(ending(page)).toContainText('自動で送信');
  await say(page);
  await expect(sending(page)).toBeVisible();
  expect(await y()).toBe(before);
  await expect.poll(() => sent.join('')).toBe(PASTED);
  await expect.poll(() => sent.join('')).toBe(`${PASTED}\r`);
  await expect(mic(page)).toBeVisible();
});

test('a touch before then leaves the words in the pane', async ({ page }) => {
  const { sent } = await open(page, ONCE);
  await mic(page).tap();
  await expect(ending(page)).toBeVisible();
  await say(page);
  await expect.poll(() => sent.join('')).toBe(PASTED);
  await sending(page).tap();
  await expect(sending(page)).toContainText('送信をやめました');
  await page.waitForTimeout(2500);
  expect(sent.join('')).toBe(PASTED);
});

test('a conversation goes on turn after turn until it is stopped', async ({ page }) => {
  const server = await open(page, ON);
  await mic(page).tap();
  let all = '';
  for (const text of ['一つ目', '二つ目']) {
    server.text = text;
    await expect(strip(page)).toHaveAttribute('data-step', 'waiting');
    await say(page);
    all += `\x1b[200~${text}\x1b[201~\r`;
    await expect.poll(() => server.sent.join(''), { timeout: 10_000 }).toBe(all);
  }
  await expect(strip(page)).toHaveAttribute('data-step', 'waiting');
  await page.getByRole('button', { name: '連続会話を終える' }).tap();
  await expect(strip(page)).toHaveCount(0);
  await expect(mic(page)).toBeVisible();
});

test('while the agent may be asking something the pane is given nothing, and the words are kept', async ({ page }) => {
  const server = await open(page, ON);
  server.question = { status: 'question' };
  await mic(page).tap();
  await expect(strip(page)).toHaveAttribute('data-step', 'waiting');
  await say(page);
  const put = page.getByRole('button', { name: 'ペインに入れる' });
  await expect(put).toBeVisible();
  await expect(page.getByText('マイクは切れています')).toContainText('テストを流して');
  await expect(strip(page)).toHaveCount(0);
  expect(server.sent).toEqual([]);
  await put.tap();
  await expect.poll(() => server.sent.join('')).toBe(PASTED);
});

test('in a shell silence ends it too, but Enter is never pressed and it does not go on', async ({ page }) => {
  const { sent } = await open(page, ON, '');
  await mic(page).tap();
  await expect(ending(page)).toContainText('録音を終えます');
  await expect(strip(page)).toHaveCount(0);
  await say(page);
  await expect.poll(() => sent.join('')).toBe(PASTED);
  await expect(mic(page)).toBeVisible();
  await page.waitForTimeout(2500);
  expect(sent.join('')).toBe(PASTED);
});
