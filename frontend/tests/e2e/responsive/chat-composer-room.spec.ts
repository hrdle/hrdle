import { type Locator, type Page, expect, test } from '@playwright/test';
import { coverFit } from '../../../../shared/pane-cover';
import type { ConversationMessage, PaneCover } from '../../../../shared/types';
import { bootApp, openChatView, layOutAgainAndHold, showConversation } from './fixtures';

/**
 * The chat's height is shared between the conversation and what is being
 * written: the text grows until three lines of the conversation are left, and
 * keeps two lines of its own where there is no room for both.
 */

const list = (page: Page) => page.getByTestId('conversation-scroll');
const composer = (page: Page) => page.getByTestId('chat-composer');
const field = (page: Page) => composer(page).locator('textarea');
const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const LEFT = 96;

const turns = (n: number, name = 'turn') =>
  Array.from({ length: n }, (_, i) => ({
    id: `${name}${i}`, role: i % 2 ? 'assistant' : 'user', timestamp: '2026-01-01T00:00:00.000Z', content: `${name} ${i} ${'words '.repeat(30)}`,
  })) as ConversationMessage[];

/** Heights as drawn: the conversation in view, the text, and the empty space under the last message. */
const heights = (page: Page) =>
  page.evaluate(() => {
    const list = document.querySelector('[data-testid="conversation-scroll"]') as HTMLElement;
    const field = document.querySelector('[data-testid="chat-composer"] textarea') as HTMLTextAreaElement;
    const box = list.getBoundingClientRect();
    const composer = (field.closest('[data-testid="chat-composer"]') as HTMLElement).getBoundingClientRect();
    const lines = [...list.querySelectorAll('[data-index]')].at(-1)?.querySelectorAll('p');
    const last = lines?.[lines.length - 1]?.getBoundingClientRect();
    return {
      conversation: Math.round(Math.min(box.bottom, composer.top) - box.top),
      text: field.clientHeight,
      whole: field.scrollHeight,
      line: Number.parseFloat(getComputedStyle(field).lineHeight),
      under: Math.round(box.bottom - (last?.bottom ?? 0)),
      fromEnd: Math.round(list.scrollHeight - list.scrollTop - list.clientHeight),
    };
  });

async function open(page: Page, size?: { width: number; height: number }, routes?: () => Promise<unknown>) {
  test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  if (size) await page.setViewportSize(size);
  await bootApp(page, { withAgentPane: true });
  await routes?.();
  await openChatView(page);
  await showConversation(page, turns(40));
  await field(page).tap();
  await expect(kb(page)).toHaveCount(1);
  await page.waitForTimeout(400);
}

const LONG = `${'一行\n'.repeat(29)}終わり`;

const SCREENS = {
  'responsive-mobile': [undefined, { width: 360, height: 640 }, { width: 344, height: 882 }, { width: 852, height: 393 }],
  'responsive-tablet': [undefined, { width: 800, height: 1180 }],
};

for (const [project, sizes] of Object.entries(SCREENS))
  for (const size of sizes)
    test(`${project.slice(11)}, ${size ? `${size.width}x${size.height}` : 'as it is'}: a long prompt leaves three lines of the conversation`, async ({ page }, info) => {
      test.skip(info.project.name !== project);
      await open(page, size);
      const empty = await heights(page);
      // The space, and what the last line keeps under its letters.
      expect(empty.under).toBeGreaterThanOrEqual(24);
      expect(empty.under).toBeLessThanOrEqual(30);
      expect(empty.fromEnd).toBeLessThan(2);

      await field(page).fill(LONG);
      await expect.poll(async () => (await heights(page)).text).toBeGreaterThan(60);
      const long = await heights(page);
      expect(long.conversation).toBeGreaterThanOrEqual(LEFT);
      expect(long.whole).toBeGreaterThan(long.text);
      // The conversation is still at its end, a reply after it too.
      expect(long.fromEnd).toBeLessThan(2);
      await showConversation(page, turns(3, 'later'), 'conversation-update');
      await expect(list(page).getByText('later 2')).toBeVisible();
      await expect.poll(async () => (await heights(page)).fromEnd).toBeLessThan(2);
      expect((await heights(page)).conversation).toBe(long.conversation);
    });

test('where both do not fit, two lines of the prompt come first', async ({ page }, info) => {
  test.skip(info.project.name !== 'responsive-mobile', 'a low screen');
  await open(page, { width: 360, height: 520 });
  await field(page).fill(LONG);
  await expect.poll(async () => (await heights(page)).text).toBeGreaterThan(40);
  const { conversation, text, line } = await heights(page);
  expect(conversation).toBeLessThan(LEFT);
  expect(text).toBeGreaterThanOrEqual(line * 2);
  expect(text).toBeLessThan(line * 3);
  // Nothing to swipe on is left, and the button to write on the whole screen is there.
  await expect(composer(page).locator('[data-put-away-hint]')).toBeHidden();
  await expect(composer(page).getByRole('button', { name: '全画面で書く' })).toBeVisible();
});

test('the caret stays in view as the text goes past its height, and the whole screen is as before', async ({ page }) => {
  await open(page);
  await field(page).fill(LONG);
  const atEnd = () => field(page).evaluate((el: HTMLTextAreaElement) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await expect.poll(atEnd).toBeLessThan(6);
  await kb(page).locator('button').filter({ hasText: /^か$/ }).first().tap();
  await expect.poll(atEnd).toBeLessThan(6);
  const drawn = (await heights(page)).text;
  await composer(page).getByRole('button', { name: '全画面で書く' }).tap();
  await expect.poll(async () => (await heights(page)).text).toBeGreaterThan(drawn);
  await composer(page).getByRole('button', { name: 'チャットに戻る' }).tap();
  await expect.poll(async () => (await heights(page)).text).toBe(drawn);
});

test('nothing stands over the conversation, and pinching says the size while it changes', async ({ page }) => {
  await open(page);
  const over = await list(page).evaluate((el) => {
    const box = el.getBoundingClientRect();
    const found = new Set<string>();
    for (let x = box.left + 4; x < box.right; x += 8) {
      for (let y = box.bottom - 60; y < box.bottom; y += 4) {
        const at = document.elementFromPoint(x, y);
        if (at && !el.contains(at)) found.add(at.outerHTML.slice(0, 80));
      }
    }
    return [...found];
  });
  expect(over).toEqual([]);

  const box = await list(page).boundingBox();
  if (!box) throw new Error('no conversation');
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const fingers = (apart: number) => [{ x: x - apart, y, id: 0 }, { x: x + apart, y, id: 1 }];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(40) });
  for (const apart of [45, 50, 55, 60]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(apart) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const note = page.getByTestId('font-size-note').filter({ visible: true });
  await expect(note).toHaveText(/^(1[6-9]|2\d)px$/);
  await expect(note).toHaveCount(0);
});

/** A past conversation of 40 turns, opened from the history. */
async function openPast(page: Page) {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page);
  const at = '2026-01-01T00:00:00.000Z';
  const project = { dirName: 'd', projectPath: '/home/dev/project', projectName: '~/project' };
  await page.route(/\/api\/peers\/projects/, (route) => route.fulfill({ json: { projects: [{ ...project, sessionCount: 1, latestModified: at, peerId: 'local' }] } }));
  await page.route(/projects\/d\/conversations/, (route) => route.fulfill({ json: { conversations: [{ ...project, sessionId: 'h1', lastPrompt: 'an old prompt', modified: at }] } }));
  await page.route(/\/conversations\/h1/, (route) => route.fulfill({ json: { messages: turns(40) } }));
  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.getByRole('button', { name: '履歴', exact: true }).click();
  await page.getByText('an old prompt').first().click();
}

test('a past conversation ends the same space above its footer', async ({ page }) => {
  await openPast(page);
  await expect(async () => {
    await list(page).evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const under = await list(page).evaluate((el) => {
      const last = [...el.querySelectorAll('[data-index="39"] p')].at(-1)?.getBoundingClientRect();
      return last ? el.getBoundingClientRect().bottom - last.bottom : null;
    });
    expect(under).toBeGreaterThanOrEqual(24);
    expect(under).toBeLessThanOrEqual(30);
  }).toPass();
});

/** The gesture bar a phone or tablet draws over the bottom of the page. */
const BAR = 34;
const withBar = async (page: Page) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: BAR, bottomMax: BAR } });
};
const above = (page: Page, what: Locator) =>
  what.evaluate((el) => window.innerHeight - el.getBoundingClientRect().bottom);

for (const sideways of [false, true]) {
  const name = sideways ? ', the other way up' : '';
  const size = () => {
    const { width, height } = test.info().project.use.viewport ?? { width: 0, height: 0 };
    return sideways ? { width: height, height: width } : { width, height };
  };

  test(`the composer is clear of the gesture bar, and only where it is over it${name}`, async ({ page }) => {
    await withBar(page);
    await open(page, size());
    const send = composer(page).getByRole('button', { name: '送信', exact: true });
    const lastKey = kb(page).locator('button').last();
    expect(await above(page, lastKey)).toBeGreaterThanOrEqual(BAR);
    // Above a keyboard there is no bar to keep clear of.
    const box = await composer(page).boundingBox();
    const keys = await kb(page).boundingBox();
    if (box && keys && keys.y >= box.y + box.height - 1) {
      expect(box.y + box.height - ((await send.boundingBox())?.y ?? 0)).toBeLessThan(70);
    }
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await expect(kb(page)).toHaveCount(0);
    await expect.poll(() => above(page, send)).toBeGreaterThanOrEqual(BAR);
    await expect.poll(async () => (await heights(page)).fromEnd).toBeLessThan(2);
    expect((await heights(page)).under).toBeLessThanOrEqual(30);
  });

  test(`a past conversation's footer is clear of the gesture bar${name}`, async ({ page }) => {
    await withBar(page);
    await page.setViewportSize(size());
    await openPast(page);
    await expect.poll(() => above(page, page.getByRole('button', { name: '再開' }).last())).toBeGreaterThanOrEqual(BAR);
  });
}

test.describe('what is written as the layout changes is kept', () => {
  test('typed', async ({ page }) => {
    await open(page);
    await field(page).focus();
    await page.waitForTimeout(800);
    await layOutAgainAndHold(page);
    await page.keyboard.insertText('typed');
    await page.waitForTimeout(300);
    await expect(field(page)).toHaveValue('typed');
  });

  test('in the middle of a conversion', async ({ page }) => {
    await open(page);
    await field(page).focus();
    await page.waitForTimeout(800);
    await field(page).evaluate((el) => {
      const events: string[] = [];
      Object.assign(window, { events });
      for (const type of ['compositionstart', 'compositionend']) el.addEventListener(type, () => events.push(type));
    });
    const cdp = await page.context().newCDPSession(page);
    const compose = (text: string) =>
      cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    await page.keyboard.insertText('前');
    await compose('か');
    await layOutAgainAndHold(page);
    await compose('かん');
    await page.waitForTimeout(300);
    await expect(field(page)).toHaveValue('前かん');
    await layOutAgainAndHold(page);
    await compose('かんじ');
    await cdp.send('Input.insertText', { text: '漢字' });
    await page.waitForTimeout(300);
    await expect(field(page)).toHaveValue('前漢字');
    // One conversion, not one cut short and another begun.
    expect(await page.evaluate(() => (window as unknown as { events: string[] }).events)).toEqual(['compositionstart', 'compositionend']);
  });

  test("on Hrdle's keyboard", async ({ page }) => {
    await open(page);
    await field(page).tap();
    const key = (name: string | RegExp) => page.locator('[data-soft-keyboard]').getByRole('button', { name, exact: typeof name === 'string' }).first();
    await key('か').tap();
    await key('な').tap();
    await page.waitForTimeout(500);
    const enter = await key(/確定/).boundingBox();
    if (!enter) throw new Error('no Enter');
    // Of its own place, not of the page: that would wait until it is no longer busy.
    await layOutAgainAndHold(page);
    await page.touchscreen.tap(enter.x + enter.width / 2, enter.y + enter.height / 4);
    await page.waitForTimeout(1200);
    await expect(field(page)).toHaveValue('かな');
  });

  test('the suggested prompt', async ({ page }) => {
    await open(page, undefined, () =>
      page.route('**/suggestion', (route) => route.fulfill({ json: { suggestion: 'run the tests' } })));
    const chip = page.getByTestId('chat-suggestion').getByRole('button').or(page.getByTestId('chat-suggestion')).first();
    await expect(chip).toBeVisible();
    await field(page).focus();
    await page.waitForTimeout(800);
    await layOutAgainAndHold(page);
    await page.keyboard.press('Tab');
    await page.keyboard.insertText(' now');
    await page.waitForTimeout(300);
    await expect(field(page)).toHaveValue('run the tests now');
  });
});

/** A server that leaves the panes' part beside a keyboard over them, as the real one does. */
async function serveCovers(page: Page) {
  const pane = { blockId: '%1', isActive: true, agent: 'claude', agentSessionId: 'sess-1', currentCommand: 'claude', currentPath: '/home/dev/project' };
  const session = {
    id: 'demo', name: 'demo', instanceId: 'demo-1', state: 'idle', theme: 'default', currentPath: '/home/dev/project',
    createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z', blocks: [pane],
  };
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    const layout = (cols: number, rows: number, cover?: PaneCover) => {
      const fit = coverFit({ x: 0, y: 0, width: cols, height: rows }, cols, rows, cover);
      const leaf = { type: 'leaf', x: 0, y: 0, width: cols, height: rows, blockId: 1, ...(fit ? { fit } : {}) };
      ws.send(JSON.stringify({ type: 'layout', sessionId: 'demo', layout: leaf, zoomedPaneId: null, coverApplied: true }));
    };
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe' && msg.sessionId === 'demo') {
        ws.send(JSON.stringify({ type: 'subscribed', sessionId: 'demo' }));
        layout(100, 30);
      } else if (msg.type === 'resize') layout(msg.cols, msg.rows, msg.cover);
      else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
    });
  });
  await bootApp(page, { sessions: [session], ownsWebSocket: true });
  await page.goto('/?workspace=demo');
}

for (const over of [false, true]) {
  const where = over ? 'over the panes' : 'under them';
  test(`with a gesture bar, the space for it comes and goes with the keyboard ${where}, never a frame later`, async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-tablet', "a phone's keyboard is in the composer, or beside it");
    if (over) {
      await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
      await serveCovers(page);
      await openChatView(page);
    } else await open(page);
    await withBar(page);
    await field(page).blur();
    await expect(kb(page)).toHaveCount(0);
    await page.waitForTimeout(500);
    // Looked at after every change of the page, before the browser has laid it
    // out for a frame: a space decided from a measure is not there yet.
    await composer(page).evaluate((el, bar) => {
      const wrong: string[] = [];
      let below = 0;
      const look = () => {
        const gap = window.innerHeight - el.getBoundingClientRect().bottom;
        const pad = Number.parseFloat(getComputedStyle(el).paddingBottom);
        if (gap > 1) below += 1;
        if (gap < 1 ? pad < bar : pad >= bar) wrong.push(`${Math.round(gap)}px from the bottom with ${pad}px`);
      };
      look();
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true });
      Object.assign(window, { seen: () => ({ wrong, below }) });
    }, BAR);
    for (let i = 0; i < 3; i++) {
      await field(page).tap();
      await expect(kb(page)).toBeVisible();
      await page.waitForTimeout(400);
      await field(page).blur();
      await expect(kb(page)).toHaveCount(0);
      await page.waitForTimeout(400);
    }
    const { wrong, below } = await page.evaluate(() => (window as unknown as { seen: () => { wrong: string[]; below: number } }).seen());
    expect(wrong).toEqual([]);
    expect(below).toBeGreaterThan(0);
  });
}
