import { type Page, expect, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView, showConversation } from './fixtures';

/**
 * What is written while a prompt is on its way belongs to the next one: it
 * outlives the answer, and a prompt that did not go comes back in front of it.
 */

test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

const composer = (page: Page) => page.getByTestId('chat-composer');
const field = (page: Page) => composer(page).locator('textarea');
const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const sendButton = (page: Page) => composer(page).getByRole('button', { name: '送信', exact: true });
const touch = () => test.info().project.name !== 'responsive-pc';

/** The chat, with a prompt that is answered when the test says so. */
async function open(page: Page, options: Parameters<typeof bootApp>[1] = {}) {
  const prompts: { text: string; images: string[] }[] = [];
  const waiting: ((ok: boolean) => void)[] = [];
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page, { withAgentPane: true, ...options });
  await page.route('**/blocks/**/prompt', async (route) => {
    prompts.push(route.request().postDataJSON());
    const ok = await new Promise<boolean>((resolve) => waiting.push(resolve));
    await route.fulfill(ok ? { json: {} } : { status: 500, json: { error: 'gone' } });
  });
  await openChatView(page);
  await field(page).click();
  await page.waitForTimeout(400);
  const answer = async (ok: boolean, onScreen = true) => {
    await expect.poll(() => waiting.length).toBe(1);
    waiting.shift()?.(ok);
    if (ok || !onScreen) await page.waitForTimeout(300);
    else await expect(composer(page).getByText(/gone/)).toBeVisible();
  };
  return { prompts, answer };
}

/** A chat whose agent is in the middle of a turn. */
const WORKING = {
  sessions: [{
    id: 'demo', name: 'demo', instanceId: 'demo-1', state: 'idle', theme: 'default', currentPath: '/home/dev/project',
    createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z', agentSessionId: 'sess-1',
    blocks: [{ blockId: '%1', isActive: true, agent: 'claude', agentSessionId: 'sess-1', currentCommand: 'claude', currentPath: '/home/dev/project', indicatorState: 'processing' }],
  }],
} as unknown as Parameters<typeof bootApp>[1];
const stopButton = (page: Page) => composer(page).getByRole('button', { name: '止める（Esc）' });

async function press(page: Page) {
  if (touch()) await sendButton(page).tap();
  else await sendButton(page).click();
}

for (const ok of [true, false]) {
  const kept = (typed: string) => (ok ? typed : `first\n${typed}`);

  test.describe(ok ? 'once it has gone' : 'when it did not go', () => {
    test('what was typed is there, the caret after it', async ({ page }) => {
      const { prompts, answer } = await open(page);
      await field(page).fill('first');
      await press(page);
      await field(page).focus();
      await page.keyboard.insertText('n');
      await page.keyboard.insertText('ew');
      await page.keyboard.press('ArrowLeft');
      await answer(ok);
      await expect(field(page)).toHaveValue(kept('new'));
      await page.keyboard.insertText('X');
      await expect(field(page)).toHaveValue(kept('neXw'));
      expect(prompts).toEqual([{ text: 'first', images: [] }]);
    });

    test('a conversion under way goes on', async ({ page }) => {
      const { answer } = await open(page);
      await field(page).fill('first');
      await press(page);
      await field(page).focus();
      await field(page).evaluate((el) => {
        const events: string[] = [];
        Object.assign(window, { events });
        for (const type of ['compositionstart', 'compositionend']) el.addEventListener(type, () => events.push(type));
      });
      const cdp = await page.context().newCDPSession(page);
      const compose = (text: string) =>
        cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await compose('か');
      await compose('かん');
      await answer(ok);
      await compose('かんじ');
      await expect(field(page)).toHaveValue('かんじ');
      await cdp.send('Input.insertText', { text: '漢字' });
      await expect(field(page)).toHaveValue(kept('漢字'));
      expect(await page.evaluate(() => (window as unknown as { events: string[] }).events)).toEqual(['compositionstart', 'compositionend']);
    });

    test("what was written on Hrdle's keyboard is there", async ({ page }) => {
      test.skip(!touch(), 'touch screens only');
      const { answer } = await open(page);
      const key = (name: string | RegExp) => kb(page).getByRole('button', { name, exact: typeof name === 'string' }).first();
      await field(page).fill('first');
      await press(page);
      if (!(await kb(page).count())) await field(page).tap();
      await key('か').tap();
      await key('な').tap();
      await answer(ok);
      await key(/確定/).tap();
      // The word being composed is the keyboard's until it is committed, so the
      // box had nothing in it to keep the prompt that came back apart from.
      await expect(field(page)).toHaveValue(ok ? 'かな' : 'firstかな');
    });
  });
}

test('a prompt that did not go is all that is in the box when nothing was written since', async ({ page }) => {
  const { answer } = await open(page);
  await field(page).fill('first\nsecond');
  await press(page);
  await answer(false);
  await expect(field(page)).toHaveValue('first\nsecond');
});

test('the box is empty at once, and a second press neither sends nor stops', async ({ page }) => {
  const { prompts, answer } = await open(page, WORKING);
  const keys: string[] = [];
  await page.route('**/blocks/**/keys', (route) => {
    keys.push(route.request().postData() ?? '');
    return route.fulfill({ json: {} });
  });
  await expect(stopButton(page)).toBeVisible();
  await field(page).fill('first');
  const at = await sendButton(page).boundingBox();
  if (!at) throw new Error('no send');
  await press(page);
  await expect(field(page)).toHaveValue('');
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(sendButton(page)).toBeDisabled();
  await answer(true);
  expect(prompts).toHaveLength(1);
  expect(keys).toEqual([]);
  // Once it has gone, stopping is offered again.
  await expect(stopButton(page)).toBeVisible();
});

test('an image pasted meanwhile stays for the next prompt', async ({ page }) => {
  const { prompts, answer } = await open(page);
  await page.route('**/api/images', (route) =>
    route.fulfill({ json: { path: '/tmp/next.png', filename: 'next.png' } }));
  await field(page).fill('first');
  await press(page);
  await field(page).evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([1])], 'next.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await answer(true);
  await expect(sendButton(page)).toBeEnabled();
  await press(page);
  await answer(true);
  expect(prompts[1]).toEqual({ text: '', images: ['/tmp/next.png'] });
});

test('a prompt that did not go is in the box after the chat was left meanwhile', async ({ page }) => {
  const { answer } = await open(page);
  await field(page).fill('first');
  await press(page);
  await field(page).focus();
  await page.keyboard.insertText('new');
  await answerOffScreen();
  await openChatView(page);
  await expect(field(page)).toHaveValue('first\nnew');

  async function answerOffScreen() {
    await page.getByTestId('action-chat').first().getByRole('button', { name: /^Term(inal)?$/ }).click();
    await expect(composer(page)).toHaveCount(0);
    await answer(false, false);
  }
});

const pending = (page: Page) => page.getByTestId('chat-pending-prompt');
const mark = (page: Page) => pending(page).getByText('送信しています…');
const turn = (id: string, content: string, role: 'user' | 'assistant' = 'user') =>
  ({ id, role, content, timestamp: '2026-01-01T00:00:00.000Z' }) as ConversationMessage;
const before = [turn('m0', 'an earlier prompt'), turn('m1', 'its reply', 'assistant')];

/** Notes, at every change of the page and every frame, how many places `first` is in. */
const watchPlaces = (page: Page) =>
  page.evaluate(() => {
    const seen: number[] = [];
    const look = () => {
      const box = document.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer"] textarea');
      const said = [...document.querySelectorAll('[data-testid="conversation-scroll"] p')].filter((p) => p.textContent === 'first').length;
      const n = (box?.value.includes('first') ? 1 : 0) + said;
      if (seen.at(-1) !== n) seen.push(n);
    };
    look();
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
    const frame = () => { look(); requestAnimationFrame(frame); };
    frame();
    Object.assign(window, { places: () => seen });
  });
const places = (page: Page) => page.evaluate(() => (window as unknown as { places: () => number[] }).places());

test.describe('the prompt on its way is at the end of the conversation', () => {
  for (const recorded of ['after the answer', 'before it'])
    test(`and in one place throughout, recorded ${recorded}`, async ({ page }) => {
      const { answer } = await open(page);
      await showConversation(page, before);
      await field(page).fill('first');
      await watchPlaces(page);
      await press(page);
      await expect(pending(page)).toHaveText('first');
      const record = () => showConversation(page, [turn('m2', 'first')], 'conversation-update');
      if (recorded === 'before it') await record();
      await answer(true);
      if (recorded === 'after the answer') {
        await expect(pending(page)).toHaveText('first');
        await record();
      }
      await expect(pending(page)).toHaveCount(0);
      await expect(page.getByTestId('conversation-scroll').getByText('first', { exact: true })).toHaveCount(1);
      expect(await places(page)).toEqual([1]);
    });

  test('and back in the box, never in both, when it did not go', async ({ page }) => {
    const { answer } = await open(page);
    await showConversation(page, before);
    await field(page).fill('first');
    await watchPlaces(page);
    await press(page);
    await expect(pending(page)).toHaveText('first');
    await answer(false);
    await expect(pending(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue('first');
    expect(await places(page)).toEqual([1]);
  });

  test('where there is no conversation yet, and in a chat left and come back to', async ({ page }) => {
    const { answer } = await open(page);
    await field(page).fill('first');
    await watchPlaces(page);
    await press(page);
    await expect(pending(page)).toHaveText('first');
    expect(await places(page)).toEqual([1]);
    await page.getByTestId('action-chat').first().getByRole('button', { name: /^Term(inal)?$/ }).click();
    await expect(composer(page)).toHaveCount(0);
    await openChatView(page);
    await expect(pending(page)).toHaveText('first');
    await field(page).fill('next');
    await expect(sendButton(page)).toBeDisabled();
    await answer(true);
    await expect(sendButton(page)).toBeEnabled();
  });

  test('marked as being sent only when the answer is slow, moving nothing', async ({ page }) => {
    const { answer } = await open(page);
    await showConversation(page, before);
    await page.evaluate(() => {
      const w = window as unknown as { marks: number };
      w.marks = 0;
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="chat-pending-prompt"] .animate-spin')) w.marks += 1;
      }).observe(document.body, { subtree: true, childList: true });
    });
    await field(page).fill('quick');
    await press(page);
    await answer(true);
    await page.waitForTimeout(1200);
    expect(await page.evaluate(() => (window as unknown as { marks: number }).marks)).toBe(0);
    await showConversation(page, [turn('m2', 'quick')], 'conversation-update');
    await expect(pending(page)).toHaveCount(0);

    await field(page).fill('slow');
    await press(page);
    await expect(pending(page)).toHaveText('slow');
    await page.waitForTimeout(300);
    const at = await pending(page).boundingBox();
    await expect(mark(page)).toBeVisible();
    expect(await pending(page).boundingBox()).toEqual(at);
    // Clear of the composer under it.
    const m = await mark(page).boundingBox();
    const c = await composer(page).boundingBox();
    expect(m && c && m.y + m.height <= c.y + 1).toBe(true);
    await answer(true);
    await expect(mark(page)).toHaveCount(0);
    await expect(pending(page)).toHaveText('slow');
  });
});

test('no answer at all: the prompt is back, with word that it may have arrived', async ({ page }) => {
  await open(page);
  await showConversation(page, before);
  await field(page).fill('first');
  await press(page);
  await expect(composer(page).getByRole('alert')).toHaveText(
    '応答がありません。届いていることもあるので、会話を確かめてから送り直してください',
    { timeout: 14_000 },
  );
  await expect(field(page)).toHaveValue('first');
  await expect(pending(page)).toHaveCount(0);
});

test('a stop never answered for says so, and that it may have gone', async ({ page }) => {
  await open(page, WORKING);
  await page.route('**/blocks/**/keys', () => {});
  await stopButton(page).click();
  await expect(composer(page).getByRole('alert')).toHaveText('応答がありません。届いていることもあるので、画面を確かめてください', { timeout: 14_000 });
});

test('failing after another block was turned to, it goes back to its own', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-mobile', 'one chat on screen at a time');
  const block = (n: 1 | 2, active: number) => ({
    blockId: `%${n}`, isActive: n === active, agent: 'claude', agentSessionId: `sess-${n}`, currentCommand: 'claude', currentPath: '/home/dev/project',
  });
  const session = (active: number) => ({
    id: 'demo', name: 'demo', instanceId: 'demo-1', state: 'idle', theme: 'default', currentPath: '/home/dev/project',
    createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z', blocks: [block(1, active), block(2, active)],
  });
  await page.routeWebSocket('**/ws/**', (ws) => {
    const layout = () => {
      const leaf = (blockId: number, x: number) => ({ type: 'leaf', x, y: 0, width: 50, height: 30, blockId });
      ws.send(JSON.stringify({ type: 'layout', sessionId: 'demo', zoomedPaneId: null, layout: { type: 'horizontal', x: 0, y: 0, width: 101, height: 30, children: [leaf(1, 0), leaf(2, 51)] } }));
    };
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session(1)] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe') {
        ws.send(JSON.stringify({ type: 'subscribed', sessionId: 'demo' }));
        layout();
      } else if (msg.type === 'select-block') {
        ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session(Number(String(msg.blockId).replace('%', '')))] }));
      } else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
    });
  });
  const { answer, prompts } = await open(page, { sessions: [session(1)] as never, ownsWebSocket: true });
  const tab = (n: number) => page.getByTestId('pane-tabs').getByRole('tab').nth(n);
  await field(page).fill('first');
  await press(page);
  await expect(pending(page)).toHaveText('first');
  await tab(1).click();
  await expect(tab(1)).toHaveAttribute('aria-selected', 'true');
  await openChatView(page);
  await expect(pending(page)).toHaveCount(0);
  await field(page).fill('for the other');
  await answer(false, false);
  await expect(field(page)).toHaveValue('for the other');
  await expect(composer(page).getByRole('alert')).toHaveCount(0);
  await tab(0).click();
  await expect(field(page)).toHaveValue('first');
  await expect(pending(page)).toHaveCount(0);
  expect(prompts).toHaveLength(1);
});

test('failing after another session was turned to, it goes back to its own', async ({ page }) => {
  test.skip(test.info().project.name === 'responsive-mobile', 'its list is a page of its own');
  const session = (n: number) => ({
    id: `s${n}`, name: `s${n}`, instanceId: `s${n}-1`, state: 'idle', theme: 'default', currentPath: '/home/dev/project',
    createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z', agentSessionId: `sess-${n}`,
    blocks: [{ blockId: `%${n}`, isActive: true, agent: 'claude', agentSessionId: `sess-${n}`, currentCommand: 'claude', currentPath: '/home/dev/project' }],
  });
  const { answer } = await open(page, { sessions: [session(1), session(2)] as never });
  const turnTo = async (n: 1 | 2) => {
    await page.keyboard.press(`Control+${n}`);
    await expect(page.getByText(`s${n}`, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(`s${3 - n}`, { exact: true })).toHaveCount(0);
  };
  await turnTo(2);
  await openChatView(page);
  await turnTo(1);
  // The same box throughout, turned to another session's draft.
  await field(page).evaluate((el) => { el.dataset.same = 'yes'; });
  await field(page).fill('first');
  await press(page);
  await expect(pending(page)).toHaveText('first');
  await turnTo(2);
  await expect(pending(page)).toHaveCount(0);
  expect(await field(page).getAttribute('data-same')).toBe('yes');
  await field(page).fill('for the other');
  await answer(false, false);
  await expect(field(page)).toHaveValue('for the other');
  await expect(composer(page).getByRole('alert')).toHaveCount(0);
  await turnTo(1);
  await expect(field(page)).toHaveValue('first');
  await expect(pending(page)).toHaveCount(0);
});
