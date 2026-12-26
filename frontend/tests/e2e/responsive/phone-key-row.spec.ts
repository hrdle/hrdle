import { type BrowserContext, type Page, expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * The row of keys above a pane's letters.
 */

const pane = (command: string) => ({
  id: 'demo',
  name: 'demo',
  instanceId: 'demo-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastAccessedAt: '2026-01-01T00:00:00.000Z',
  state: 'idle',
  currentPath: '/home/dev/project',
  theme: 'default',
  blocks: [
    {
      blockId: '%1',
      isActive: true,
      currentCommand: command,
      currentPath: '/home/dev/project',
      ...(command === 'claude' ? { agent: 'claude', agentSessionId: 'sess-1' } : {}),
    },
  ],
});

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const key = (page: Page, name: string) => kb(page).getByRole('button', { name, exact: true });
const hint = (page: Page) => page.locator('[data-put-away-hint]');
const phoneOnly = () => test.skip(() => test.info().project.name !== 'responsive-mobile', "the phone's keyboard");
const ARROWS = '矢印（動かす向きにフリック）';
const ROW = ['Ctrl', 'Esc', ARROWS, 'Tab', 'Shift'];

/** What the keyboard sent the pane, decoded. */
async function open(page: Page, command = 'claude', lang = 'ja', others: ReturnType<typeof pane>[] = []) {
  const sent: string[] = [];
  const session = pane(command);
  await page.addInitScript((lang) => {
    localStorage.setItem('hrdle-language', lang);
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
  }, lang);
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session, ...others] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe' && msg.sessionId === session.id) {
        ws.send(JSON.stringify({ type: 'subscribed', sessionId: session.id }));
        ws.send(
          JSON.stringify({
            type: 'layout',
            sessionId: session.id,
            layout: { type: 'leaf', x: 0, y: 0, width: 100, height: 30, blockId: 1 },
            zoomedPaneId: null,
            coverApplied: true,
          }),
        );
      } else if (msg.type === 'input') sent.push(Buffer.from(msg.data, 'base64').toString());
      else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
    });
  });
  await bootApp(page, { sessions: [session, ...others], ownsWebSocket: true });
  if (test.info().project.name === 'responsive-mobile') {
    await page.getByRole('button', { name: /キーボードを表示|Show keyboard/i }).click();
  }
  await expect(kb(page)).toBeVisible();
  return sent;
}

const box = async (page: Page, name: string) => {
  const b = await key(page, name).boundingBox();
  if (!b) throw new Error(`no ${name}`);
  return b;
};

/** The room between a key's label and its border, on the narrower side. */
const labelRoom = (page: Page, name: string) =>
  key(page, name).evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const [text, key] = [range.getBoundingClientRect(), el.getBoundingClientRect()];
    return Math.min(text.left - key.left, key.right - text.right) - el.clientLeft;
  });

/** Whether the hint is on the one line of the band that shows. */
const hintShows = (page: Page) =>
  hint(page).evaluate((el) => {
    const [h, k] = [el.getBoundingClientRect(), (el.closest('[data-soft-keyboard]') as HTMLElement).getBoundingClientRect()];
    const at = document.elementFromPoint(h.left + h.width / 2, h.top + h.height / 2);
    return h.top < k.top + 40 && (el === at || el.contains(at));
  });

/** The machine held a press up past the time it would have been dropped in, so nothing was measured. */
class NotMeasured extends Error {}
const inTime = (late: number) => {
  if (late > 390) throw new NotMeasured(`not measured: the press came ${Math.round(late)}ms after, too late to be dropped`);
};

const TRIES = 5;

/** An ordinary press comes after the 400ms in which the keyboard drops one as meant for the candidate picked. */
const PAST_DROPPING = 500;

/** A test measured again, on a page of its own, where nothing was. Anything else that fails fails it at once: a press dropped only sometimes is a failure. */
const measured = (run: (page: Page) => Promise<void>) => async ({ context }: { context: BrowserContext }) => {
  const { timeout } = test.info();
  for (let n = 1; ; n++) {
    test.setTimeout(timeout * n);
    const page = await context.newPage();
    try {
      await run(page);
      return;
    } catch (e) {
      if (!(e instanceof NotMeasured) || n === TRIES) throw e;
    } finally {
      await page.close();
    }
  }
};

test.describe('on a phone', () => {
  phoneOnly();

  for (const [width, height] of [[360, 640], [393, 727], [420, 900], [727, 393]] as const) {
    for (const command of ['claude', 'zsh']) {
      test(`${width}x${height}, ${command}: five keys with room for their labels`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await open(page, command);
        const frame = await kb(page).boundingBox();
        if (!frame) throw new Error('no keyboard');
        const row = await Promise.all(ROW.map((name) => box(page, name)));
        expect(new Set(row.map((b) => Math.round(b.y))).size).toBe(1);
        for (const [i, name] of ROW.entries()) {
          expect(await labelRoom(page, name), name).toBeGreaterThan(name === 'Ctrl' ? 1 : 2);
          if (name !== ARROWS) expect(row[i].width, name).toBeCloseTo(row[0].width, 0);
          if (i > 0) expect(row[i].x, name).toBeGreaterThan(row[i - 1].x + row[i - 1].width);
        }
      });
    }
  }

  test('sent as the finger lifts, unless it slid off, and Ctrl is let go', async ({ page }) => {
    const sent = await open(page);
    await key(page, 'Esc').tap();
    await expect.poll(() => sent).toEqual(['\x1b']);
    const b = await box(page, 'Esc');
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y - 60, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(sent).toHaveLength(1);
    const ctrl = key(page, 'Ctrl');
    await ctrl.tap();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'true');
    await key(page, 'Esc').tap();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => sent).toEqual(['\x1b', '\x1b']);
  });

  test('the hint beside what the band offers', async ({ page }) => {
    await open(page);
    for (const width of [420, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(key(page, '貼り付け')).toBeInViewport({ ratio: 1 });
      expect(await hintShows(page)).toBe(true);
    }
  });
});

test.describe('a second touch at the bottom of a candidate', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'a touch keyboard');

  /** Touches `at`, where a candidate is, and again after `gap` ms: which buttons were given the two. */
  async function touchTwice(page: Page, at: { x: number; y: number }, gap: number) {
    await page.evaluate(() => {
      const log = { up: 0, late: 0, given: [] as string[] };
      Object.assign(window, { log });
      window.addEventListener('pointerdown', (e) => {
        log.late = e.timeStamp - log.up;
        log.given.push((e.target as Element).closest('button')?.textContent ?? '');
      }, true);
      window.addEventListener('pointerup', (e) => { log.up = e.timeStamp; }, true);
    });
    await page.touchscreen.tap(at.x, at.y);
    await page.waitForTimeout(gap);
    await page.touchscreen.tap(at.x, at.y);
    const { late, given } = await page.evaluate(() => (window as unknown as { log: { late: number; given: string[] } }).log);
    if (gap < 400) inTime(late);
    return given;
  }

  /** Picks the candidate over `name` by a touch `off` px above that key, and touches there again after `gap` ms. */
  async function twice(page: Page, sent: string[], name: 'Tab', off: number, gap: number) {
    const k = await box(page, name);
    await key(page, '/').tap();
    await expect(kb(page).getByRole('button', { name: /^\/clear/ })).toBeVisible();
    await page.waitForTimeout(500);
    const given = await touchTwice(page, { x: k.x + k.width / 2, y: k.y - off }, gap);
    // The browser gives a touch this near to the key, as it does a finger.
    expect(given[1]).toContain('Tab');
    await expect.poll(() => sent.some((s) => s.startsWith('/'))).toBe(true);
    await page.waitForTimeout(PAST_DROPPING);
  }

  // Tab, because nothing in the band is over it to be given the touch.
  const tabs = (sent: string[]) => sent.filter((d) => d === '\t').length;

  for (const off of [4, 8])
    test(`${off}px above a key does not press it`, measured(async (page) => {
      const sent = await open(page);
      await twice(page, sent, 'Tab', off, 80);
      expect(tabs(sent)).toBe(0);
      // The next one, on the key, is its own.
      await key(page, 'Tab').tap();
      await expect.poll(() => tabs(sent)).toBe(1);
    }));

  test('is the key\'s again after a moment', async ({ page }) => {
    const sent = await open(page);
    await twice(page, sent, 'Tab', 4, 500);
    await expect.poll(() => tabs(sent)).toBe(1);
  });

  /** Counts what each chip does: a file chooser, a read of the clipboard, text to the pane. */
  async function chipsDone(page: Page, sent: string[]) {
    let choosers = 0;
    page.on('filechooser', () => choosers++);
    await page.evaluate(() => {
      Object.assign(window, { pastes: 0 });
      navigator.clipboard.readText = async () => {
        (window as unknown as { pastes: number }).pastes++;
        return '';
      };
    });
    return async (chip: string) =>
      chip === '+ 画像'
        ? choosers
        : chip === '貼り付け'
          ? page.evaluate(() => (window as unknown as { pastes: number }).pastes)
          : sent.filter((s) => s === chip).length;
  }

  // What is typed for a candidate to lie over the middle of the chip, and the candidate.
  for (const { chip, command, type, picks } of [
    { chip: '+ 画像', command: 'claude', type: ['/'], picks: /^\/compact/ },
    { chip: '貼り付け', command: 'claude', type: ['か'], picks: /^か$/ },
    { chip: 'git status', command: 'zsh', type: Array(8).fill('か'), picks: /^(か{8}|カ{8})$/ },
  ])
    for (const [gap, taken] of [[80, false], [300, false], [500, true]] as const)
      test(`${chip} back in a candidate's place: touched ${gap}ms after, it is ${taken ? 'pressed' : 'not'}`, measured(async (page) => {
        test.skip(chip === '+ 画像' && test.info().project.name === 'responsive-mobile', 'a phone has it under the keys');
        if (test.info().project.name === 'responsive-mobile') await page.setViewportSize({ width: 393, height: 727 });
        const sent = await open(page, command);
        const done = await chipsDone(page, sent);
        if (command === 'zsh') await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).tap();
        const c = await box(page, chip);
        const at = { x: c.x + c.width / 2, y: c.y + c.height / 2 };
        for (const k of type) await kb(page).getByRole('button', { name: k, exact: true }).last().tap();
        await expect(key(page, chip)).toHaveCount(0);
        await page.waitForTimeout(500);
        const given = await touchTwice(page, at, gap);
        expect(given[0]).toMatch(picks);
        expect(given[1]).toBe(chip);
        await page.waitForTimeout(PAST_DROPPING);
        expect(await done(chip)).toBe(taken ? 1 : 0);
        // The next one is its own.
        await key(page, chip).tap();
        await expect.poll(() => done(chip)).toBe(taken ? 2 : 1);
      }));

  test('a chip is pressed at once where the candidates went without one being picked', async ({ page }) => {
    const sent = await open(page);
    const done = await chipsDone(page, sent);
    const c = await box(page, '貼り付け');
    await key(page, 'か').tap();
    await expect(key(page, '貼り付け')).toHaveCount(0);
    await key(page, '削除').tap();
    await page.touchscreen.tap(c.x + c.width / 2, c.y + c.height / 2);
    await expect.poll(() => done('貼り付け')).toBe(1);
  });

  for (const opener of ['/', 'か'])
    test(`${opener}: an arrow pressed right after a candidate is taken`, async ({ page }) => {
      const sent = await open(page);
      const arrow = await box(page, ARROWS);
      await key(page, opener).tap();
      const candidate = kb(page).getByRole('button', { name: opener === '/' ? /^\/clear/ : 'カ', exact: true });
      await expect(candidate).toBeVisible();
      await page.waitForTimeout(500);
      const c = await candidate.boundingBox();
      if (!c) throw new Error('no candidate');
      await page.touchscreen.tap(c.x + c.width / 2, c.y + c.height / 2);
      // Right under its upper edge, the nearest a press on the key comes to the band.
      const [x, y] = [arrow.x + arrow.width / 2, arrow.y + 1];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 30, y);
      await page.mouse.up();
      await expect.poll(() => sent.filter((s) => s === '\x1b[C')).toHaveLength(1);
    });
});

test('a tablet has the same ones', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-tablet', "the tablet's keyboard");
  await open(page);
  const ys = await Promise.all(ROW.map(async (name) => Math.round((await box(page, name)).y)));
  expect(new Set(ys).size).toBe(1);
  await expect(kb(page).getByRole('button', { name: /^\^/ })).toHaveCount(0);
});

test.describe('Shift', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'a touch keyboard');

  /** Puts a finger on `name`, slides it by (dx, dy) and lifts it. */
  const flick = async (page: Page, name: string, dx: number, dy: number) => {
    const b = await box(page, name);
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + dx, at.y + dy, { steps: 4 });
    await page.mouse.up();
  };

  const pressed = (page: Page, name: string, on: boolean) => expect(key(page, name)).toHaveAttribute('aria-pressed', String(on));

  test('holds for one key: a letter, an arrow, Tab, Enter', async ({ page }) => {
    const sent = await open(page, 'zsh');
    const shift = key(page, 'Shift');
    const next = async (press: () => Promise<unknown>, bytes: string) => {
      const had = sent.length;
      await shift.tap();
      await pressed(page, 'Shift', true);
      await press();
      await pressed(page, 'Shift', false);
      await expect.poll(() => sent.slice(had).join('')).toBe(bytes);
    };
    await next(() => key(page, 'ABC').tap(), 'A');
    await key(page, 'abc').first().tap();
    await expect.poll(() => sent.join('')).toBe('Aa');
    await next(() => flick(page, ARROWS, 40, 0), '\x1b[1;2C');
    await next(() => key(page, 'Tab').tap(), '\x1b[Z');
    // A new line, as Enter flicked up is.
    const had = sent.length;
    await flick(page, '確定・送信', 0, -60);
    await expect.poll(() => sent.length).toBeGreaterThan(had);
    const newLine = sent.slice(had).join('');
    expect(newLine).not.toBe('\r');
    await next(() => key(page, '確定・送信').tap(), newLine);
    await next(() => key(page, 'Esc').tap(), '\x1b');
  });

  test('with Ctrl, both go out in an arrow, and a press that did nothing gives them back', async ({ page }) => {
    const sent = await open(page);
    await key(page, 'Shift').tap();
    await key(page, 'Ctrl').tap();
    await key(page, ARROWS).tap();
    await pressed(page, 'Shift', true);
    await pressed(page, 'Ctrl', true);
    await flick(page, ARROWS, -40, 0);
    await expect.poll(() => sent).toEqual(['\x1b[1;6D']);
    await pressed(page, 'Shift', false);
    await pressed(page, 'Ctrl', false);
  });

  test('is let go by a second press', async ({ page }) => {
    await open(page);
    await key(page, 'Shift').tap();
    await expect(key(page, 'ABC')).toBeVisible();
    await key(page, 'Shift').tap();
    await pressed(page, 'Shift', false);
    await expect(key(page, 'か')).toBeVisible();
  });

  test('Tab flicked left is Shift+Tab, once however long it is held, and slid any other way nothing', async ({ page }) => {
    const sent = await open(page);
    await key(page, 'Tab').tap();
    await flick(page, 'Tab', -40, 0);
    await expect.poll(() => sent).toEqual(['\t', '\x1b[Z']);
    await flick(page, 'Tab', 40, 0);
    await flick(page, 'Tab', 0, -60);
    const b = await box(page, 'Tab');
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x - 20, b.y + b.height / 2, { steps: 4 });
    await page.waitForTimeout(800);
    await page.mouse.up();
    await expect.poll(() => sent).toEqual(['\t', '\x1b[Z', '\x1b[Z']);
  });

  test('Ctrl and a letter: after ^C a line starts afresh', async ({ page }) => {
    const sent = await open(page);
    const slash = kb(page).getByRole('button', { name: /^\/clear/ });
    await key(page, '、').tap();
    await key(page, '/').tap();
    await expect.poll(() => sent.join('')).toBe('、/');
    await expect(slash).toHaveCount(0);
    await key(page, 'Ctrl').tap();
    // On the letters while Ctrl is held: c is the ABC key flicked up.
    const abc = await kb(page).getByRole('button', { name: /^abc/ }).first().boundingBox();
    if (!abc) throw new Error('no letters');
    await page.mouse.move(abc.x + abc.width / 2, abc.y + abc.height / 2);
    await page.mouse.down();
    await page.mouse.move(abc.x + abc.width / 2, abc.y - 30, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => sent.at(-1)).toBe('\x03');
    await key(page, '/').tap();
    await expect(slash).toBeVisible();
  });

  test('Tab a little to the left is still Tab', async ({ page }) => {
    const sent = await open(page);
    await flick(page, 'Tab', -24, 0);
    await flick(page, 'Tab', -20, -14);
    await expect.poll(() => sent).toEqual(['\t', '\t']);
  });

  test('is let go by the keys that change the letters', async ({ page }) => {
    await open(page);
    const change = kb(page).getByRole('button', { name: 'かなと英字の切り替え' });
    await key(page, 'Shift').tap();
    await change.tap();
    await pressed(page, 'Shift', false);
    await expect(key(page, 'abc').first()).toBeVisible();
    await key(page, 'Shift').tap();
    await key(page, 'Ctrl').tap();
    await kb(page).getByRole('button', { name: '大文字', exact: true }).tap();
    await pressed(page, 'Shift', false);
    await pressed(page, 'Ctrl', false);
  });

  test('is let go by another pane', async ({ page }) => {
    test.skip(test.info().project.name !== 'responsive-tablet', 'a phone puts the keyboard away with the pane');
    await open(page, 'claude', 'ja', [{ ...pane('claude'), id: 'other', name: 'other', instanceId: 'other-1' }]);
    await key(page, 'Shift').tap();
    await key(page, 'Ctrl').tap();
    await pressed(page, 'Ctrl', true);
    await page.keyboard.press('Control+2');
    await expect(page.locator('header, [data-keep-clear="header"]').first()).toContainText('other');
    await pressed(page, 'Shift', false);
    await pressed(page, 'Ctrl', false);
  });

  test('two fingers: a latch is neither lost nor left behind', async ({ page }) => {
    const sent = await open(page);
    const cdp = await page.context().newCDPSession(page);
    const points = new Map<number, { x: number; y: number }>();
    const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', id: number, name?: string, dx = 0) => {
      if (name) {
        const b = await box(page, name);
        points.set(id, { x: b.x + b.width / 2 + dx, y: b.y + b.height / 2 });
      }
      // An end names the fingers that lift, the others every finger there is.
      const named = [...points].filter(([p]) => type !== 'touchEnd' || p === id);
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: named.map(([id, at]) => ({ id, ...at })) });
      if (type === 'touchEnd') points.delete(id);
    };
    // Ctrl waits on the arrows while another finger latches Shift: both are held after.
    await key(page, 'Ctrl').tap();
    await touch('touchStart', 1, ARROWS);
    await touch('touchStart', 2, 'Shift');
    await touch('touchEnd', 2);
    await touch('touchEnd', 1);
    await pressed(page, 'Ctrl', true);
    await pressed(page, 'Shift', true);
    await key(page, 'Ctrl').tap();
    // A letter typed meanwhile was the next key.
    await touch('touchStart', 1, ARROWS);
    await touch('touchStart', 2, 'か');
    await touch('touchEnd', 2);
    await touch('touchEnd', 1);
    await pressed(page, 'Shift', false);
    await key(page, '確定・送信').tap();
    const had = sent.length;
    // Two fingers on the arrows: the second has what the first held.
    await key(page, 'Ctrl').tap();
    await touch('touchStart', 1, ARROWS, -8);
    await touch('touchStart', 2, ARROWS, 8);
    await touch('touchMove', 2, ARROWS, -40);
    await touch('touchEnd', 1);
    await touch('touchEnd', 2);
    await expect.poll(() => sent.slice(had)).toContain('\x1b[1;5D');
    await pressed(page, 'Ctrl', false);
  });

  test('what a modifier was held for is counted, and nothing else', async ({ page }) => {
    const used: unknown[] = [];
    const sent = await open(page, 'zsh');
    await page.route('**/api/keyboard/combos', (route) => {
      used.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { success: true } });
    });
    await flick(page, 'Tab', -40, 0);
    await key(page, 'Ctrl').tap();
    await flick(page, ARROWS, -40, 0);
    await key(page, 'Ctrl').tap();
    await key(page, 'abc').last().tap();
    await key(page, 'Shift').tap();
    await key(page, 'ABC').tap();
    await key(page, 'Tab').tap();
    await flick(page, ARROWS, -40, 0);
    await expect.poll(() => sent.length).toBe(6);
    // Pressed twice in a row is twice, and held down is once.
    await flick(page, 'Tab', -40, 0);
    await flick(page, 'Tab', -40, 0);
    await key(page, 'Ctrl').tap();
    const b = await box(page, ARROWS);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 40, b.y + b.height / 2, { steps: 4 });
    await page.waitForTimeout(800);
    await page.mouse.up();
    expect(sent.filter((s) => s === '\x1b[1;5C').length).toBeGreaterThan(2);
    await expect.poll(() => used).toEqual(['S-Tab', 'C-Left', 'C-a', 'S-Tab', 'S-Tab', 'C-Right'].map((combo) => ({ combo, program: 'shell' })));
  });
});
