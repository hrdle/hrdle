import { type Locator, type Page, expect, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView, showConversation } from './fixtures';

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

async function open(page: Page, size?: { width: number; height: number }) {
  test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  if (size) await page.setViewportSize(size);
  await bootApp(page, { withAgentPane: true });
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

test('the text size control, opened, is clear of the last line', async ({ page }) => {
  await open(page);
  const top = await list(page).evaluate((el) => el.parentElement?.querySelector('[aria-label="Increase font size"]')?.parentElement?.getBoundingClientRect().top);
  // The letters, not the paragraph's box with its line spacing.
  const line = await list(page).evaluate((el) => {
    const letters = document.createRange();
    letters.selectNodeContents([...el.querySelectorAll('[data-index="39"] p')].at(-1) as Element);
    return [...letters.getClientRects()].at(-1)?.bottom;
  });
  // Less than a pixel is the rounding of the two boxes.
  expect(top).toBeGreaterThan((line as number) - 1);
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
