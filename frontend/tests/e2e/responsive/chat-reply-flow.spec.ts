import { type Page, expect, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView, showConversation } from './fixtures';

/**
 * A reply said while its chat is open flows in line by line. The page's clock
 * stands still and is moved by hand, so nothing here waits for an animation.
 */

const list = (page: Page) => page.getByTestId('conversation-scroll');
const reply = (page: Page) => page.getByTestId('chat-reply').last();
/**
 * Waits for the browser to draw, which the stopped clock does not hold. The list
 * is put right between a change of size and the drawing of it, and a read in
 * between sees what is never on screen.
 */
const drawn = (page: Page) =>
  list(page).evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        const seen = new IntersectionObserver(() => {
          seen.disconnect();
          resolve();
        });
        seen.observe(el);
      }),
  );
const fromEnd = (page: Page) => list(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

const say = (id: string, content: string, role: 'user' | 'assistant' = 'assistant', more = {}) =>
  ({ id, role, content, timestamp: '2026-01-01T00:00:00.000Z', ...more }) as ConversationMessage;
const history = Array.from({ length: 30 }, (_, i) => say(`h${i}`, `turn ${i} ${'words '.repeat(30)}`, i % 2 ? 'assistant' : 'user'));
const LONG = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ${'and more words '.repeat(12)}`).join('\n\n');
const TABLE = `Before.\n\n| Name | Count |\n|---|---|\n${Array.from({ length: 8 }, (_, i) => `| row ${i} | ${i} |`).join('\n')}\n\n\`\`\`ts\n${Array.from({ length: 10 }, (_, i) => `const a${i} = ${i};`).join('\n')}\n\`\`\`\n\nAfter.`;

/** How much of the last reply shows, in pixels, against its whole height. */
const shown = (page: Page) =>
  reply(page).evaluate((el) => {
    const whole = el.getBoundingClientRect().height;
    return { flowing: el.style.clipPath !== '', height: whole + Number.parseFloat(el.style.marginBottom || '0'), whole };
  });
const parts = (page: Page) => page.getByTestId('chat-reply').evaluateAll((els) => els.filter((el) => (el as HTMLElement).style.clipPath !== '').length);

async function open(page: Page, messages = history) {
  await page.clock.install();
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await showConversation(page, messages);
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
  // Past the moment after the page came up, which is not one to flow in.
  await page.clock.runFor(2000);
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
}
const arrive = async (page: Page, ...messages: ConversationMessage[]) => {
  await showConversation(page, messages, 'conversation-update');
  const last = messages[messages.length - 1];
  await expect(page.getByText(last.content.split('\n')[0].slice(0, 12)).last()).toBeAttached();
};

test.describe('a reply said while the chat is open', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'drawn as on a tablet');

  test('starts with next to nothing, grows, stays at the end, and is whole within a second and a half', async ({ page }) => {
    await open(page);
    await arrive(page, say('r1', LONG));
    const first = await shown(page);
    expect(first.flowing).toBe(true);
    expect(first.height).toBeLessThan(60);

    let last = first.height;
    for (let i = 0; i < 3; i++) {
      await page.clock.runFor(300);
      const now = await shown(page);
      expect(now.flowing).toBe(true);
      expect(now.height).toBeGreaterThan(last);
      expect(now.whole).toBe(first.whole);
      expect(await fromEnd(page)).toBeLessThan(2);
      last = now.height;
    }
    await page.clock.runFor(700);
    expect(await shown(page)).toEqual({ flowing: false, height: first.whole, whole: first.whole });
    await expect.poll(() => fromEnd(page)).toBeLessThan(2);
  });

  test('a short one takes a third of a second', async ({ page }) => {
    await open(page);
    await arrive(page, say('r1', 'Done now.'));
    expect((await shown(page)).flowing).toBe(true);
    await page.clock.runFor(150);
    expect((await shown(page)).flowing).toBe(true);
    await page.clock.runFor(200);
    expect((await shown(page)).flowing).toBe(false);
  });

  test('a table and code are laid out once, and all of it is there to be read and copied', async ({ page }) => {
    await open(page);
    await arrive(page, say('r1', TABLE));
    const shape = () =>
      reply(page).evaluate((el) => {
        const top = el.getBoundingClientRect().top;
        return [...el.querySelectorAll('p, table, tr, pre')].map((b) => {
          const r = b.getBoundingClientRect();
          return [b.tagName, Math.round(r.top - top), Math.round(r.width), Math.round(r.height)].join();
        });
      });
    const before = await shape();
    expect(before.length).toBeGreaterThan(10);
    await expect(reply(page)).toContainText('After.');
    await page.clock.runFor(400);
    expect((await shown(page)).flowing).toBe(true);
    expect(await shape()).toEqual(before);
    await page.clock.runFor(1500);
    expect(await shape()).toEqual(before);
  });

  test('the next one shows the rest of it at once', async ({ page }) => {
    await open(page);
    await arrive(page, say('r1', LONG));
    await page.clock.runFor(200);
    await arrive(page, say('r2', `Second ${LONG}`));
    expect(await parts(page)).toBe(1);
    expect((await shown(page)).height).toBeLessThan(60);
  });

  test('a tap on the chat shows the rest', async ({ page }) => {
    await open(page);
    await arrive(page, say('r1', LONG));
    await page.clock.runFor(200);
    await list(page).tap({ position: { x: 30, y: 60 } });
    await page.clock.runFor(1);
    expect((await shown(page)).flowing).toBe(false);
  });

  test('holds still under a finger', async ({ page }) => {
    await open(page);
    await arrive(page, say('r1', LONG));
    await page.clock.runFor(200);
    await list(page).dispatchEvent('pointerdown', { pointerType: 'mouse', button: 0 });
    const held = await shown(page);
    await page.clock.runFor(300);
    expect(await shown(page)).toEqual(held);
    await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'mouse' })));
    await page.clock.runFor(1);
    expect((await shown(page)).flowing).toBe(false);
  });

  for (const how of ['the mouse moves without a button', 'three seconds pass'] as const) {
    test(`a press whose release is never heard of does not keep the rest hidden: ${how}`, async ({ page }) => {
      await open(page);
      await arrive(page, say('r1', LONG));
      await list(page).dispatchEvent('pointerdown', { pointerType: 'mouse', buttons: 1 });
      await page.clock.runFor(2000);
      expect((await shown(page)).flowing).toBe(true);
      if (how === 'three seconds pass') await page.clock.runFor(1000);
      else {
        await list(page).dispatchEvent('pointermove', { pointerType: 'mouse', buttons: 0 });
        await page.clock.runFor(50);
      }
      expect(await parts(page)).toBe(0);
    });
  }

  test('all of it shows after three seconds even when no frame is ever drawn', async ({ page }) => {
    await open(page);
    await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
    await arrive(page, say('r1', LONG));
    await page.clock.runFor(2900);
    expect((await shown(page)).flowing).toBe(true);
    await page.clock.runFor(200);
    expect(await parts(page)).toBe(0);
  });

  test('a picture that takes its height on the way leaves no gap below the words', async ({ page }) => {
    let show = () => {};
    const asked = new Promise<void>((resolve) => { show = resolve; });
    await page.route('**/late.svg', async (route) => {
      await asked;
      await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300"/></svg>' });
    });
    await open(page);
    await arrive(page, say('r1', `Before.\n\n![late](https://pictures.example/late.svg)\n\n${LONG}`));
    await page.clock.runFor(200);
    const { whole } = await shown(page);
    show();
    await expect.poll(async () => (await shown(page)).whole).toBeGreaterThan(whole + 50);
    await page.clock.runFor(100);
    const { flowing, rowHeight, out } = await reply(page).evaluate((el) => {
      const corners = el.style.clipPath.match(/-?[\d.]+px/g) ?? [];
      return {
        flowing: el.style.clipPath !== '',
        rowHeight: (el.closest('[data-index]') as HTMLElement).getBoundingClientRect().bottom - el.getBoundingClientRect().top,
        out: Number.parseFloat(corners[corners.length - 1] ?? '0'),
      };
    });
    expect(flowing).toBe(true);
    expect(rowHeight - out).toBeLessThan(40);
    expect(await fromEnd(page)).toBeLessThan(2);
  });

  test('the answer in an Even AI card flows in as well', async ({ page }) => {
    await open(page, [...history, say('e1', '[Even AI] how is it going', 'user')]);
    await arrive(page, say('r1', LONG));
    await expect(page.getByTestId('chat-even-ai-card')).toBeVisible();
    expect((await shown(page)).flowing).toBe(true);
    await page.clock.runFor(1600);
    expect((await shown(page)).flowing).toBe(false);
  });
});

const field = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400"/></svg>';

/** What changes the size of the chat, or of what is in it, while a reply flows in. */
const CHANGES = {
  'the keyboard comes up': {
    before: async () => {},
    change: async (page: Page) => {
      await field(page).tap();
      await expect(kb(page)).toHaveCount(1);
    },
  },
  'the keyboard goes away': {
    before: async (page: Page) => {
      await field(page).tap();
      await expect(kb(page)).toHaveCount(1);
      await page.clock.runFor(2000);
    },
    // A press on the chat, which shows the rest of the reply as well.
    change: async (page: Page) => {
      await list(page).tap({ position: { x: 8, y: 60 } });
      await page.clock.runFor(30);
      await expect(kb(page)).toHaveCount(0);
    },
  },
  'the field grows by five lines': {
    before: async () => {},
    change: async (page: Page) => field(page).fill('one\ntwo\nthree\nfour\nfive\nsix'),
  },
  'a picture in the turn before it loads': {
    before: async () => {},
    change: async (page: Page) => {
      await page.evaluate(() => (window as unknown as { showPicture: () => void }).showPicture());
    },
  },
};

test.describe('the list around a reply on its way', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'drawn as on a tablet');

  for (const [name, { before, change }] of Object.entries(CHANGES))
    for (const where of ['at the end', 'moved up on the way'] as const)
      test(`${name}, ${where}`, async ({ page }) => {
        let show = () => {};
        const asked = new Promise<void>((resolve) => { show = resolve; });
        await page.exposeFunction('showPicture', () => show());
        await page.route('**/late.svg', async (route) => {
          await asked;
          await route.fulfill({ contentType: 'image/svg+xml', body: PICTURE });
        });
        await open(page, [...history, say('p1', 'With a picture.\n\n![late](https://pictures.example/late.svg)\n\nBelow it.')]);
        await before(page);
        await expect.poll(() => fromEnd(page)).toBeLessThan(2);
        await arrive(page, say('r1', LONG));
        // More of it out than fits the view, so that the picture is above that.
        await page.clock.runFor(800);

        const size = () => list(page).evaluate((el) => `${el.clientWidth}x${el.clientHeight} ${[...el.querySelectorAll('img')].map((i) => i.getBoundingClientRect().height)}`);
        /** The first paragraph of the reply in view, and how far it has moved since. */
        const reading = () =>
          reply(page).evaluateHandle((el) => {
            const top = () => (el.closest('[data-testid="conversation-scroll"]') as HTMLElement).getBoundingClientRect().top;
            const p = [...el.querySelectorAll('p')].find((p) => p.getBoundingClientRect().top >= top()) as Element;
            const y = () => (p.isConnected ? p.getBoundingClientRect().top - top() : Number.NaN);
            return { name: p.textContent?.slice(0, 12), was: y(), y };
          });
        if (where === 'moved up on the way') {
          await list(page).hover();
          await page.mouse.wheel(0, -160);
          // The wheel's own scrolling is the browser's, and does not wait for the clock.
          let at = -1;
          await expect
            .poll(async () => {
              const was = at;
              at = await fromEnd(page);
              return at > 100 && at === was;
            })
            .toBe(true);
          await page.clock.runFor(300);
        }
        const text = await reading();
        expect(await text.evaluate(({ name }) => name)).not.toBe('Paragraph 0 ');
        const sizeWas = await size();
        await change(page);
        // The keyboard takes a frame or two, and the clock stands still.
        await expect.poll(async () => {
          await page.clock.runFor(10);
          return size();
        }).not.toBe(sizeWas);
        expect((await shown(page)).flowing).toBe(name !== 'the keyboard goes away');
        for (let i = 0; i < 25; i++) {
          await drawn(page);
          if (where === 'at the end') expect(await fromEnd(page)).toBeLessThan(2);
          else expect(await text.evaluate(({ was, y }) => Math.abs(y() - was))).toBeLessThanOrEqual(2);
          await page.clock.runFor(100);
        }
        expect(await parts(page)).toBe(0);
        if (where === 'at the end') await expect.poll(() => fromEnd(page)).toBeLessThan(2);
      });
});

test.describe('shown at once', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'drawn as on a tablet');

  test('what the chat opens with, and what comes with a reconnect', async ({ page }) => {
    await open(page);
    expect(await parts(page)).toBe(0);
    await showConversation(page, [...history, say('r1', LONG)]);
    await expect(page.getByText('Paragraph 39')).toBeAttached();
    expect(await parts(page)).toBe(0);
  });

  test('the person\'s own words, and a tool\'s card', async ({ page }) => {
    await open(page);
    await arrive(page, say('u1', 'My own words', 'user'));
    expect(await parts(page)).toBe(0);
    await showConversation(page, [say('t1', '', 'assistant', { toolUse: [{ id: 'c1', name: 'Bash', input: { command: 'ls' } }] })], 'conversation-update');
    await expect(page.getByText('Bash').last()).toBeAttached();
    expect(await parts(page)).toBe(0);
  });

  test('a reply that comes while the reader is further up', async ({ page }) => {
    await open(page);
    await list(page).hover();
    await page.mouse.wheel(0, -1500);
    await expect.poll(() => fromEnd(page)).toBeGreaterThan(1000);
    await showConversation(page, [say('r1', LONG)], 'conversation-update');
    await expect(page.getByRole('button', { name: /new messages|latest|新着/i })).toBeVisible();
    expect(await parts(page)).toBe(0);
  });

  test('a reply that comes while text is selected, which holds the list where it is', async ({ page }) => {
    await open(page);
    await page.getByText('turn 29').evaluate((el) => document.getSelection()?.selectAllChildren(el));
    await arrive(page, say('r1', LONG));
    expect(await parts(page)).toBe(0);
  });

  test('with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    await arrive(page, say('r1', LONG));
    expect(await parts(page)).toBe(0);
  });

  test('a reply handed over as the page shows again', async ({ page }) => {
    await open(page);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await arrive(page, say('r1', LONG));
    expect(await parts(page)).toBe(0);
  });
});

test.describe('an agent whose transcript is asked for', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'drawn as on a tablet');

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

  async function openThread(page: Page) {
    const server = { messages: [...history, say('r1', 'It began so.')], rev: 1, down: false };
    await page.clock.install();
    await bootApp(page, { sessions: [SESSION] });
    await page.route(`**/api/conversations/${THREAD}?**`, async (route) => {
      if (server.down) return route.abort('failed');
      const since = new URL(route.request().url()).searchParams.get('since');
      const cursor = String(server.rev);
      const { messages } = server;
      await route.fulfill({
        json:
          since === null ? { cursor, reset: true, messages } : since === cursor ? { cursor, unchanged: true } : { cursor, from: history.length, messages: messages.slice(history.length) },
      });
    });
    await openChatView(page);
    await expect(page.getByText('It began so.')).toBeVisible();
    await expect.poll(() => fromEnd(page)).toBeLessThan(2);
    await page.clock.runFor(2000);
    await page.clock.pauseAt(new Date(Date.now() + 60_000));
    const goOn = (words: string) => {
      server.messages = [...history, say('r1', words)];
      server.rev++;
    };
    return { server, goOn };
  }
  /** Lets one poll go out and its answer be drawn, moving the clock no further than it must. */
  const poll = async (page: Page, text: string) => {
    await expect
      .poll(async () => {
        if (await page.getByText(text).count()) return true;
        await page.clock.runFor(1000);
        return false;
      }, { intervals: [50] })
      .toBe(true);
  };

  test('what is added to a reply flows in below what was already there', async ({ page }) => {
    const { goOn } = await openThread(page);
    expect(await parts(page)).toBe(0);
    const before = await reply(page).evaluate((el) => el.getBoundingClientRect().height);
    // A long one, so that the second in which its answer lands does not end it.
    goOn(`It began so.\n\n${LONG}`);
    await poll(page, 'Paragraph 39');
    const now = await shown(page);
    expect(now.flowing).toBe(true);
    expect(now.height).toBeGreaterThan(before);
    expect(now.height).toBeLessThan(now.whole);
    await page.clock.runFor(1600);
    expect((await shown(page)).flowing).toBe(false);
  });

  test('what was said while the server could not be asked is shown at once', async ({ page }) => {
    const { server, goOn } = await openThread(page);
    server.down = true;
    await page.clock.runFor(20_000);
    goOn(`It began so.\n\n${LONG}`);
    server.down = false;
    await poll(page, 'Paragraph 39');
    expect(await parts(page)).toBe(0);
  });
});
