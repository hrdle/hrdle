import { type JSHandle, type Page, expect, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView, showConversation } from './fixtures';

/**
 * A reader who has just moved up keeps the line they are reading, whatever
 * changes above it and however soon: the list may still be moving under the
 * finger that threw it. Real time throughout, since a throw is the browser's.
 */

const list = (page: Page) => page.getByTestId('conversation-scroll');
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400"/></svg>';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
/** How long after the move up began, in milliseconds. */
const WAITS = [0, 100, 200, 400, 800, 1500];

const say = (id: string, content: string, role: 'user' | 'assistant' = 'assistant', more = {}) =>
  ({ id, role, content, timestamp: '2026-01-01T00:00:00.000Z', ...more }) as ConversationMessage;
const turns = (n: number, name = 'turn') =>
  Array.from({ length: n }, (_, i) => say(`${name}${i}`, `${name} ${i} ${'words '.repeat(30)}`, i % 2 ? 'assistant' : 'user'));
const long = (k: number) => Array.from({ length: 40 }, (_, i) => `Reply ${k} paragraph ${i} ${'and more words '.repeat(12)}`).join('\n\n');

interface Watch {
  /** The furthest the line has been drawn from where the reader's own scrolling takes it. */
  most: number;
  last: number;
  /** The furthest it has been drawn from where it was, whoever moved the list. */
  moved: number;
}

/**
 * Follows the first line in view. What the app writes to the position is told
 * from the reader's scrolling by listening in on it.
 */
const watch = (page: Page, what?: JSHandle<Element>) =>
  list(page).evaluateHandle((el, what): Watch => {
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop') as Required<PropertyDescriptor>;
    const at = () => own.get.call(el) as number;
    const heard = el as HTMLElement & { byApp?: number };
    if (heard.byApp === undefined) {
      heard.byApp = 0;
      const count = (write: () => void) => {
        const before = at();
        write();
        heard.byApp = (heard.byApp ?? 0) + at() - before;
      };
      Object.defineProperty(el, 'scrollTop', { get: at, set: (v: number) => count(() => own.set.call(el, v)) });
      const to = el.scrollTo.bind(el) as (o?: ScrollToOptions) => void;
      el.scrollTo = ((o?: ScrollToOptions) => count(() => to(o))) as typeof el.scrollTo;
    }
    const top = () => el.getBoundingClientRect().top;
    const line = what ?? [...el.querySelectorAll('[data-index] p:not(:has(img))')].find((p) => p.getBoundingClientRect().top >= top());
    if (!line) throw new Error('no line in view');
    const now = () => ({ y: line.isConnected ? line.getBoundingClientRect().top - top() : Number.NaN, byReader: at() - (heard.byApp ?? 0) });
    const was = now();
    const seen: Watch = { most: 0, last: 0, moved: 0 };
    // Once a frame, as it is about to be drawn: an observer hears of what it
    // begins to observe after the layout, and after the observers made before it.
    const drawn = new ResizeObserver(() => {
      const { y, byReader } = now();
      seen.last = Math.abs(y - was.y + (byReader - was.byReader));
      seen.most = Math.max(seen.most, seen.last);
      seen.moved = Math.max(seen.moved, Math.abs(y - was.y));
    });
    const each = () => {
      drawn.unobserve(el);
      drawn.observe(el);
      requestAnimationFrame(each);
    };
    each();
    return seen;
  }, what);

/** A finger that throws the list, or a turn of the wheel, towards what came before. */
async function moveUp(page: Page, how: 'finger' | 'wheel') {
  if (how === 'wheel') {
    await list(page).hover();
    await page.mouse.wheel(0, -260);
    return;
  }
  const b = await list(page).boundingBox();
  if (!b) throw new Error('no list');
  const x = b.x + b.width / 2;
  const y = b.y + 60;
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at === undefined ? [] : [{ x, y: at }] });
  await send('touchStart', y);
  for (let i = 1; i <= 8; i++) await send('touchMove', y + 25 * i);
  await send('touchEnd');
  await cdp.detach();
}

async function open(page: Page, messages: ConversationMessage[]) {
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await showConversation(page, messages);
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
}
const fromEnd = (page: Page) => list(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
async function toEnd(page: Page) {
  await list(page).hover();
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 20_000);
      return fromEnd(page);
    })
    .toBeLessThan(2);
  // Until it follows again: not while the wheel may still be turning.
  await page.waitForTimeout(1300);
}

/** Once `changed`, and what follows from it is over. */
async function furthest(page: Page, line: Awaited<ReturnType<typeof watch>>, changed: () => Promise<boolean>) {
  await expect.poll(changed).toBe(true);
  await page.waitForTimeout(400);
  return line.evaluate((w) => Math.round(w.most));
}

test.describe('just after moving up', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');
  test.setTimeout(90_000);
  // The tablet of these specs says it is an iPad, where the list is only put
  // right once it has stopped; that is a test of its own.
  test.use({ userAgent: ANDROID });

  for (const how of ['finger', 'wheel'] as const)
    for (const reply of ['on its way', 'whole'] as const)
        test(`a picture above, by ${how}, the reply ${reply}`, async ({ page }) => {
          const shows = new Map<string, () => void>();
          await page.route('**/late.svg', async (route) => {
            await new Promise<void>((resolve) => shows.set(new URL(route.request().url()).pathname, resolve));
            await route.fulfill({ contentType: 'image/svg+xml', body: PICTURE });
          });
          await open(page, turns(30));
          await page.waitForTimeout(1200);
          const moved: Record<number, number> = {};
          for (const wait of WAITS) {
            const alt = `late ${wait}`;
            await showConversation(
              page,
              [say(`p${wait}`, `Before it.\n\n![${alt}](https://pictures.example/${wait}/late.svg)\n\nBelow it.`), say(`r${wait}`, long(wait))],
              'conversation-update',
            );
            await page.waitForTimeout(reply === 'whole' ? 1900 : 700);
            await moveUp(page, how);
            await page.waitForTimeout(wait);
            const line = await watch(page);
            shows.get(`/${wait}/late.svg`)?.();
            const img = page.locator(`img[alt="${alt}"]`);
            moved[wait] = await furthest(page, line, async () => (await img.count()) === 0 || (await img.evaluate((i) => i.clientHeight)) > 100);
            await toEnd(page);
          }
          expect(moved).toEqual(Object.fromEntries(WAITS.map((w) => [w, expect.closeTo(0, -0.7)])));
        });

  for (const how of ['finger', 'wheel'] as const)
    test(`a tool card opened and closed, by ${how}`, async ({ page }) => {
      const OUTPUT = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
      const calls = Array.from({ length: 60 }, (_, i) => [
        say(`c${i}`, `Step ${i}. ${'words '.repeat(12)}`, 'assistant', { toolUse: [{ id: `call${i}`, name: 'Bash', input: { command: `ls ${i}` } }] }),
        say(`o${i}`, '', 'user', { toolResult: [{ toolUseId: `call${i}`, output: OUTPUT }] }),
      ]).flat();
      await open(page, calls);
      await page.waitForTimeout(1200);
      const moved: Record<string, number> = {};
      for (const wait of WAITS) {
        await moveUp(page, how);
        await page.waitForTimeout(wait);
        // By script, so that nothing but the opening itself moves the list.
        const card = await list(page).evaluateHandle((el) => {
          const top = el.getBoundingClientRect().top + 40;
          return [...el.querySelectorAll<HTMLElement>('[data-testid="tool-row"]')].find((r) => r.getBoundingClientRect().top > top) as HTMLElement;
        });
        const line = await watch(page, card);
        const rows = () => list(page).evaluate((el) => el.scrollHeight);
        for (const step of ['open', 'close']) {
          const before = await rows();
          await card.evaluate((c) => c.click());
          moved[`${step} ${wait}`] = await furthest(page, line, async () => (await rows()) !== before);
        }
      }
      expect(moved).toEqual(Object.fromEntries(Object.keys(moved).map((k) => [k, expect.closeTo(0, -0.7)])));
    });

  for (const how of ['finger', 'wheel'] as const)
    test(`older messages read in above, by ${how}`, async ({ page }) => {
      const PAGE = 40;
      const all = turns(PAGE * (WAITS.length + 1), 'Message');
      const at = { agent: 'codex', agentSessionId: 'thread-1', currentPath: '/home/dev/project' };
      const session = { id: 'demo', name: 'demo', instanceId: 'demo-1', createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z', state: 'idle', ...at, blocks: [{ blockId: '%1', isActive: true, ...at }] };
      await bootApp(page, { sessions: [session] });
      let answer: (() => void) | null = null;
      await page.route('**/api/conversations/thread-1?**', async (route) => {
        const q = new URL(route.request().url()).searchParams;
        const cursor = String(all.length);
        const part = (to: number) => ({ messages: all.slice(to - PAGE, to), ...(to > PAGE ? { older: to - PAGE } : {}) });
        if (q.has('since')) return route.fulfill({ json: { cursor, unchanged: true } });
        if (!q.has('before')) return route.fulfill({ json: { cursor, reset: true, ...part(all.length) } });
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        await route.fulfill({ json: { cursor: q.get('cursor'), ...part(Number(q.get('before'))) } });
      });
      await openChatView(page);
      await expect.poll(() => fromEnd(page)).toBeLessThan(2);
      await page.waitForTimeout(1200);
      const moved: Record<number, number> = {};
      const height = () => list(page).evaluate((el) => el.scrollHeight);
      for (const wait of WAITS) {
        for (let i = 0; !answer && i < 100; i++) {
          await list(page).hover();
          await page.mouse.wheel(0, -600);
          await page.waitForTimeout(60);
        }
        await moveUp(page, how);
        await page.waitForTimeout(wait);
        const line = await watch(page);
        const before = await height();
        const go = answer as (() => void) | null;
        answer = null;
        go?.();
        moved[wait] = await furthest(page, line, async () => (await height()) > before + 1000);
      }
      expect(moved).toEqual(Object.fromEntries(WAITS.map((w) => [w, expect.closeTo(0, -0.7)])));
    });
});

test.describe('at the end', () => {
  test.use({ userAgent: ANDROID });

  const called = (text: string) =>
    Array.from({ length: 30 }, (_, i) => [
      say(`c${i}`, text, 'assistant', { toolUse: [{ id: `call${i}`, name: 'Bash', input: { command: `ls ${i}` } }] }),
      say(`o${i}`, '', 'user', { toolResult: [{ toolUseId: `call${i}`, output: Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n') }] }),
    ]).flat();
  const height = (page: Page) => list(page).evaluate((el) => el.scrollHeight);
  /** The first card in view, some way below the top. */
  const cardInView = (page: Page) =>
    list(page).evaluateHandle((el) => {
      const top = el.getBoundingClientRect().top + 40;
      return [...el.querySelectorAll<HTMLElement>('[data-testid="tool-row"]')].find((r) => r.getBoundingClientRect().top > top) as HTMLElement;
    });

  test('a card opened stays under the finger when its message begins above the view', async ({ page }) => {
    test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
    // More paragraphs than the screen has room for, whatever the width of its letters.
    const parts = Math.ceil((page.viewportSize()?.height ?? 0) / 16);
    await open(page, called(Array.from({ length: parts }, (_, i) => `Part ${i}.`).join('\n\n')));
    await page.waitForTimeout(1200);
    const card = await cardInView(page);
    const above = await card.evaluate((c) => (c.closest('[data-index]') as Element).getBoundingClientRect().top - (c.closest('[data-testid="conversation-scroll"]') as Element).getBoundingClientRect().top);
    expect(above).toBeLessThan(0);
    const line = await watch(page, card);
    const was = await height(page);
    const box = await card.boundingBox();
    if (!box) throw new Error('no card');
    await page.touchscreen.tap(box.x + 30, box.y + box.height / 2);
    await furthest(page, line, async () => (await height(page)) > was + 100);
    expect(await line.evaluate((w) => w.moved)).toBeLessThan(2);
  });

  // Before the card's new height is laid out, which takes a frame.
  for (const input of ['wheel', 'touchstart'] as const)
    test(`a ${input} heard as a card opens does not take its height for a reply's`, async ({ page }) => {
      test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
      await open(page, called(`Step. ${'words '.repeat(12)}`));
      await page.waitForTimeout(1200);
      const card = await cardInView(page);
      const line = await watch(page, card);
      const was = await height(page);
      await card.evaluate(async (c, input) => {
        const before = c.parentElement?.clientHeight;
        c.click();
        for (let i = 0; c.parentElement?.clientHeight === before && i < 20; i++) await Promise.resolve();
        c.dispatchEvent(input === 'wheel' ? new WheelEvent(input, { deltaY: -4, bubbles: true }) : new Event(input, { bubbles: true }));
      }, input);
      await furthest(page, line, async () => (await height(page)) > was + 100);
      expect(await line.evaluate((w) => w.moved)).toBeLessThan(2);
    });

  // The list library puts a list right for a row that begins above the view, and leaves one in view to the app.
  for (const [where, words, allowed] of [
    ['above the view', long(0), true],
    ['in view', 'Run this.', true],
    ['above the view, the clipboard refused', long(0), false],
  ] as const)
    test(`a copy leaves a growing reply followed: it begins ${where}`, async ({ page, context }) => {
      test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
      // Refused, the words are copied from a text box, which is not to bring the keyboard up.
      if (allowed) await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await open(page, [...turns(10), say('r', `${words}\n\n\`\`\`sh\nls\n\`\`\`\n\nThe last words.`)]);
      await page.waitForTimeout(1200);
      /** The last row grows by 300px, at a press of its last button or by itself. */
      const grow = (press: boolean) =>
        list(page).evaluate((el, press) => {
          const row = [...el.querySelectorAll('[data-index]')].at(-1) as Element;
          if (press) ([...row.querySelectorAll('button')].at(-1) as HTMLElement).click();
          const more = document.createElement('div');
          more.style.height = '300px';
          row.append(more);
        }, press);
      for (const press of [true, false]) {
        await grow(press);
        await expect.poll(() => fromEnd(page)).toBeLessThan(2);
        // Past the second in which what grows may be what was pressed.
        await page.waitForTimeout(1200);
        expect(await fromEnd(page)).toBeLessThan(2);
      }
    });

  test('a picture coming in above moves nothing for as much as a frame', async ({ page }) => {
    test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
    let show = () => {};
    const held = new Promise<void>((resolve) => {
      show = resolve;
    });
    await page.route('**/late.svg', async (route) => {
      await held;
      await route.fulfill({ contentType: 'image/svg+xml', body: PICTURE });
    });
    await open(page, [...turns(30), say('p', 'Before it.\n\n![late](https://pictures.example/late.svg)\n\nBelow it.'), ...turns(8, 'after')]);
    await page.waitForTimeout(1200);
    const line = await watch(page);
    show();
    const picture = page.getByRole('img', { name: 'late' });
    await furthest(page, line, () => picture.evaluate((i) => i.clientHeight > 100));
    expect(await line.evaluate((w) => w.moved)).toBeLessThan(2);
    expect(await fromEnd(page)).toBeLessThan(2);
  });
});

// Three of them, so that some come in the row at the top of the view.
for (const where of ['in the turn above', 'in the reply being read'] as const)
  test(`on an iPad, pictures ${where} that come as the list moves are made up for once it stops`, async ({ page }) => {
    test.skip(test.info().project.name !== 'responsive-tablet', 'the one that says it is an iPad');
    const shows: (() => void)[] = [];
    await page.route('**/late.svg', async (route) => {
      await new Promise<void>((resolve) => shows.push(resolve));
      await route.fulfill({ contentType: 'image/svg+xml', body: PICTURE });
    });
    const pictures = [0, 1, 2].map((i) => `Before it.\n\n![late](https://pictures.example/${i}/late.svg)`).join('\n\n');
    await open(page, where === 'in the turn above' ? [...turns(30), say('p', pictures), say('r', long(0))] : [...turns(30), say('r', `${pictures}\n\n${long(0)}`)]);
    await page.waitForTimeout(1200);
    await expect.poll(() => shows.length).toBe(3);
    await moveUp(page, 'finger');
    const line = await watch(page);
    for (const show of shows) {
      show();
      await page.waitForTimeout(90);
    }
    const loaded = () => list(page).evaluate((el) => [...el.querySelectorAll('img')].filter((i) => i.clientHeight > 100).length === 3);
    await furthest(page, line, loaded);
    await expect.poll(() => line.evaluate((w) => w.last)).toBeLessThan(2);
    // And it stays there.
    await page.waitForTimeout(600);
    expect(await line.evaluate((w) => w.last)).toBeLessThan(2);
  });
