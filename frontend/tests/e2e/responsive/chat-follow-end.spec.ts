import { type Page, expect, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView, showConversation } from './fixtures';

/**
 * A chat showing its end goes on showing it, whatever changes size around or
 * in it, until the reader moves up. A reader further up keeps their place.
 */

const list = (page: Page) => page.getByTestId('conversation-scroll');
const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const field = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const news = (page: Page) => page.getByRole('button', { name: '新着メッセージ' });
const fromEnd = (page: Page) => list(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
const tablet = () => test.info().project.name === 'responsive-tablet';

const turns = (n: number, name = 'turn', extra: (i: number) => string = () => '') =>
  Array.from({ length: n }, (_, i) => ({
    id: `${name}${i}`,
    role: i % 2 ? 'assistant' : 'user',
    timestamp: '2026-01-01T00:00:00.000Z',
    content: `${name} ${i} ${'words '.repeat(30)}${extra(i)}`,
  })) as ConversationMessage[];

/** The first turn wholly in view and how far below the list's top it is. */
const reading = (page: Page) =>
  list(page).evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const row = [...el.querySelectorAll('[data-index]')].find((r) => r.getBoundingClientRect().top >= top);
    return { index: row?.getAttribute('data-index') ?? null, y: Math.round((row?.getBoundingClientRect().top ?? 0) - top) };
  });
/** The first text in view: a picture below it, in the same turn, may still push down the turns that follow. */
const markText = (page: Page) =>
  list(page).evaluateHandle((el) => {
    const top = el.getBoundingClientRect().top;
    const text = [...el.querySelectorAll('[data-index] p:not(:has(img))')].find((p) => p.getBoundingClientRect().top >= top);
    if (!text) throw new Error('no text in view');
    const y = () => (text.isConnected ? text.getBoundingClientRect().top - el.getBoundingClientRect().top : Number.NaN);
    return { was: y(), y };
  });
const placeOf = (page: Page, index: string | null) =>
  list(page).evaluate((el, index) => {
    const row = el.querySelector(`[data-index="${index}"]`);
    return row ? Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top) : null;
  }, index);

/** A finger moving over the list; `dy` above 0 reads further up. */
async function drag(page: Page, dy: number) {
  const b = await list(page).boundingBox();
  if (!b) throw new Error('no list');
  const x = b.x + b.width / 2;
  const y = b.y + (dy > 0 ? 40 : b.height - 40);
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at === undefined ? [] : [{ x, y: at }] });
  await send('touchStart', y);
  for (let i = 1; i <= 8; i++) await send('touchMove', y + (dy * i) / 8);
  await page.waitForTimeout(150);
  await send('touchMove', y + dy);
  await send('touchEnd');
  await cdp.detach().catch(() => {});
}

async function open(page: Page, messages = turns(60)) {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await showConversation(page, messages);
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
}

/** Well above the end, and at rest: past the moment a fling is over. */
async function readAbove(page: Page) {
  for (let i = 0; i < 6; i++) await drag(page, 200);
  await page.waitForTimeout(1400);
  expect(await fromEnd(page)).toBeGreaterThan(600);
}

const openKeyboard = async (page: Page) => {
  await field(page).tap();
  await expect(kb(page)).toHaveCount(1);
};

interface Scene {
  name: string;
  only?: () => boolean;
  before?: (page: Page) => Promise<void>;
  change: (page: Page) => Promise<void>;
}

const scenes: Scene[] = [
  { name: 'the keyboard comes up', change: openKeyboard },
  {
    name: 'the keyboard goes away',
    before: openKeyboard,
    change: async (page) => {
      await list(page).tap({ position: { x: 8, y: 60 } });
      await expect(kb(page)).toHaveCount(0);
    },
  },
  {
    name: 'the keyboard moves to the other side and to the middle',
    only: tablet,
    before: openKeyboard,
    change: async (page) => {
      for (const [x, place] of [[60, /-left$/], [(page.viewportSize()?.width ?? 0) / 2, /-center$/]] as const) {
        const handle = await page.locator('[data-keyboard-handle]').boundingBox();
        if (!handle) throw new Error('no handle');
        await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
        await page.mouse.down();
        await page.mouse.move(x, handle.y + handle.height / 2, { steps: 6 });
        await page.mouse.up();
        await expect(page.locator('[data-docked-keyboard]')).toHaveAttribute('data-docked-keyboard', place);
      }
    },
  },
  {
    name: 'the keyboard is made large in Settings',
    only: tablet,
    before: openKeyboard,
    change: async (page) => {
      const before = await list(page).evaluate((el) => `${el.clientWidth}x${el.clientHeight}`);
      await page.locator('[data-onboarding="session-list"]').first().click();
      await page.getByRole('button', { name: '設定' }).first().click();
      await page.getByRole('button', { name: '大', exact: true }).click();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await field(page).tap();
      await expect.poll(() => list(page).evaluate((el) => `${el.clientWidth}x${el.clientHeight}`)).not.toBe(before);
    },
  },
  {
    name: 'the screen is turned and turned back',
    change: async (page) => {
      const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
      await page.setViewportSize({ width: height, height: width });
      await page.waitForTimeout(600);
      await page.setViewportSize({ width, height });
    },
  },
  {
    name: 'the field grows by five lines',
    change: async (page) => {
      const before = await list(page).evaluate((el) => el.clientHeight);
      await field(page).fill('one\ntwo\nthree\nfour\nfive\nsix');
      await expect.poll(() => list(page).evaluate((el) => el.clientHeight)).not.toBe(before);
    },
  },
];

test.describe('a chat and its end', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  for (const { name, only, before, change } of scenes) {
    test(`${name}: the end stays, and a reply after it is followed`, async ({ page }) => {
      test.skip(!!only && !only(), 'the tablet\'s');
      await open(page);
      await before?.(page);
      await expect.poll(() => fromEnd(page)).toBeLessThan(2);
      await change(page);
      await expect.poll(() => fromEnd(page)).toBeLessThan(2);
      await showConversation(page, turns(4, 'reply'), 'conversation-update');
      await expect(page.getByText('reply 3')).toHaveCount(1);
      await expect.poll(() => fromEnd(page)).toBeLessThan(2);
      await expect(news(page)).toHaveCount(0);
    });

    test(`${name}: a reader further up keeps their place, a reply after it too`, async ({ page }) => {
      test.skip(!!only && !only(), 'the tablet\'s');
      await open(page);
      await before?.(page);
      await readAbove(page);
      if (before && (await kb(page).count()) === 0) await before(page);
      const at = await reading(page);
      await change(page);
      await page.waitForTimeout(600);
      expect(Math.abs(((await placeOf(page, at.index)) ?? 9999) - at.y)).toBeLessThanOrEqual(2);
      await showConversation(page, turns(4, 'reply'), 'conversation-update');
      await page.waitForTimeout(600);
      expect(Math.abs(((await placeOf(page, at.index)) ?? 9999) - at.y)).toBeLessThanOrEqual(2);
      await expect(news(page)).toHaveCount(1);
    });
  }

  for (const where of ['at the end', 'further up'] as const) {
    test(`a picture that loads late, ${where}`, async ({ page }) => {
      let show = () => {};
      const asked = new Promise<void>((resolve) => { show = resolve; });
      await page.route('**/late.svg', async (route) => {
        await asked;
        // One after another, a few to a frame, as a network brings them.
        await new Promise((done) => setTimeout(done, 9 * (Number(route.request().url().split('/').at(-2)) % 14)));
        await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400"/></svg>' });
      });
      // Held back in every turn, so there is one above, in and below the view.
      await open(page, turns(60, 'turn', (i) => (i % 2 ? `\n\n![late](https://pictures.example/${i}/late.svg)` : '')));
      if (where === 'further up') await readAbove(page);
      const text = await markText(page);
      const before = await list(page).evaluate((el) => el.scrollHeight);
      show();
      await expect.poll(() => list(page).evaluate((el) => el.scrollHeight)).toBeGreaterThan(before + 300);
      await page.waitForTimeout(600);
      if (where === 'at the end') expect(await fromEnd(page)).toBeLessThan(2);
      else expect(await text.evaluate(({ was, y }) => Math.abs(y() - was))).toBeLessThanOrEqual(2);
    });
  }

  test('the list growing before the scroll that a smaller view caused is heard of is not the reader leaving', async ({ page }) => {
    await open(page);
    await list(page).evaluate((el) => {
      const height = el.clientHeight;
      const grow = (e: Event) => {
        if (e.target !== el || el.clientHeight === height) return;
        window.removeEventListener('scroll', grow, true);
        // What a reply does to the list between the scroll and its event.
        const more = document.createElement('div');
        more.id = 'grown';
        more.style.height = '2000px';
        el.firstElementChild?.append(more);
        setTimeout(() => more.remove(), 1000);
      };
      window.addEventListener('scroll', grow, true);
      // As a keyboard does, but in one step: a second one would hide a wrong turn.
      el.style.maxHeight = `${height - 200}px`;
    });
    await expect(page.locator('#grown')).toHaveCount(1);
    await showConversation(page, turns(4, 'reply'), 'conversation-update');
    await page.waitForTimeout(1400);
    await expect(news(page)).toHaveCount(0);
    await expect(page.getByText('reply 3')).toBeInViewport();
  });

  // Moves after a rest, when the reader's place is already being held.
  const moves: Record<string, (page: Page, by: number) => Promise<void>> = {
    finger: (page, by) => drag(page, by),
    wheel: async (page, by) => { await list(page).hover(); await page.mouse.wheel(0, -by); },
    'find in page, which sends no input': (page, by) => list(page).evaluate((el, by) => { el.scrollTop -= by; }, by),
  };
  for (const [way, move] of Object.entries(moves)) {
    test(`a reader further up moves on from where they rested by ${way}`, async ({ page }) => {
      await open(page);
      await readAbove(page);
      for (let i = 0; i < 5; i++) {
        const at = await reading(page);
        await move(page, 150);
        await page.waitForTimeout(500);
        const moved = ((await placeOf(page, at.index)) ?? 9999) - at.y;
        // A finger's first pixels go to telling a drag from a tap.
        expect(moved).toBeGreaterThan(way === 'finger' ? 110 : 145);
        expect(moved).toBeLessThan(155);
      }
    });
  }

  test('a card opened at the end is read, not scrolled past', async ({ page }) => {
    const output = Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\n');
    const card = [
      { id: 'call', role: 'assistant', timestamp: '2026-01-01T00:00:00.000Z', content: '', toolUse: [{ id: 't1', name: 'Bash', input: { command: 'ls', description: 'List the lines' } }] },
      { id: 'result', role: 'user', timestamp: '2026-01-01T00:00:00.000Z', content: '', toolResult: [{ toolUseId: 't1', output }] },
    ] as unknown as ConversationMessage[];
    await open(page, [...turns(30), ...card]);
    const row = page.getByTestId('tool-row').filter({ hasText: 'List the lines' });
    const y = (await row.boundingBox())?.y ?? 0;
    await row.getByText('List the lines').tap();
    await expect(page.getByText('line 0').first()).toBeVisible();
    await page.waitForTimeout(300);
    await showConversation(page, turns(4, 'reply'), 'conversation-update');
    await expect(news(page)).toHaveCount(1);
    await page.waitForTimeout(1400);
    expect(Math.abs(((await row.boundingBox())?.y ?? 9999) - y)).toBeLessThanOrEqual(2);
  });

  const ways: Record<string, (page: Page) => Promise<void>> = {
    finger: (page) => drag(page, 60),
    wheel: async (page) => { await list(page).hover(); await page.mouse.wheel(0, -60); },
    key: async (page) => { await list(page).click({ position: { x: 8, y: 60 } }); await page.keyboard.press('PageUp'); },
  };
  for (const [way, up] of Object.entries(ways)) {
    test(`moving up a little by ${way} stops it, and coming back down starts it again`, async ({ page }) => {
      await open(page);
      await up(page);
      // Less than was asked for: rows measured on the way can shorten the list.
      await expect.poll(() => fromEnd(page)).toBeGreaterThan(8);
      await page.waitForTimeout(1400);
      const at = await reading(page);
      await showConversation(page, turns(4, 'reply'), 'conversation-update');
      await expect(news(page)).toHaveCount(1);
      await page.waitForTimeout(1400);
      expect(Math.abs(((await placeOf(page, at.index)) ?? 9999) - at.y)).toBeLessThanOrEqual(2);
      await news(page).click();
      await expect.poll(() => fromEnd(page)).toBeLessThan(2);
      await showConversation(page, turns(4, 'second'), 'conversation-update');
      await expect(page.getByText('second 3')).toBeInViewport();
      await expect(news(page)).toHaveCount(0);
    });
  }

  test.describe('text selected at the end', () => {
    /** Selects a word of the last message, as a long press leaves it, and says where it is. */
    const select = (page: Page) =>
      list(page).evaluate((el) => {
        const row = [...el.querySelectorAll('[data-index]')].at(-1) as Element;
        const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
          const at = texts.currentNode.textContent?.indexOf('words') ?? -1;
          if (at >= 0) document.getSelection()?.setBaseAndExtent(texts.currentNode, at, texts.currentNode, at + 5);
        }
      });
    const selectedAt = (page: Page) =>
      page.evaluate(() => {
        const s = document.getSelection();
        return s && !s.isCollapsed ? Math.round(s.getRangeAt(0).getBoundingClientRect().top) : null;
      });
    const reply = (page: Page, name: string) => showConversation(page, turns(3, name), 'conversation-update');

    test('stays where it is as replies arrive, and the end is back once it is let go', async ({ page }) => {
      await open(page);
      await select(page);
      const at = await selectedAt(page);
      expect(at).not.toBeNull();
      for (const name of ['one', 'two']) {
        await reply(page, name);
        await page.waitForTimeout(400);
        expect(await selectedAt(page)).toBe(at);
      }
      await expect(news(page)).toBeVisible();
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await expect.poll(() => fromEnd(page)).toBeLessThan(2);
      await expect(news(page)).toHaveCount(0);
      await reply(page, 'three');
      await expect(list(page).getByText('three 2')).toBeVisible();
      await expect.poll(() => fromEnd(page)).toBeLessThan(2);
    });

    test('the button goes to the end, and replies are followed again', async ({ page }) => {
      await open(page);
      await select(page);
      await reply(page, 'one');
      await news(page).tap();
      await expect.poll(() => fromEnd(page)).toBeLessThan(2);
      await reply(page, 'two');
      await expect(list(page).getByText('two 2')).toBeVisible();
      await expect.poll(() => fromEnd(page)).toBeLessThan(2);
    });

    test('a reader who moves up with it selected is not taken back', async ({ page }) => {
      await open(page);
      await select(page);
      await drag(page, 200);
      await page.waitForTimeout(1400);
      const away = await fromEnd(page);
      expect(away).toBeGreaterThan(100);
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await page.waitForTimeout(400);
      expect(Math.abs((await fromEnd(page)) - away)).toBeLessThan(2);
    });
  });
});
