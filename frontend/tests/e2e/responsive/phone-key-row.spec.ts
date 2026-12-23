import { type BrowserContext, type Page, expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * The keys above the phone's letters. With `^R` and `^O` among them they
 * would be too narrow, so those two are at the right end of the band above.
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
const ROW = ['Ctrl', 'Esc', 'Tab', '⇧Tab', '^C', ARROWS];

/** What the keyboard sent the pane, decoded. */
async function open(page: Page, command = 'claude', lang = 'ja') {
  const sent: string[] = [];
  const session = pane(command);
  await page.addInitScript((lang) => {
    localStorage.setItem('hrdle-language', lang);
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
  }, lang);
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session] }));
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
  await bootApp(page, { sessions: [session], ownsWebSocket: true });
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
      test(`${width}x${height}, ${command}: six keys with room for their labels, and two over the last`, async ({ page }) => {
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
        const [r, o, arrows] = [await box(page, '^R'), await box(page, '^O'), await box(page, ARROWS)];
        expect(Math.abs(r.x - arrows.x)).toBeLessThan(0.6);
        expect(Math.abs(o.x + o.width - arrows.x - arrows.width)).toBeLessThan(0.6);
        expect(r.y + r.height).toBeLessThanOrEqual(arrows.y);
        // What is offered scrolls beside them, never under.
        const paste = await box(page, '貼り付け');
        expect(paste.x + paste.width).toBeLessThan((await box(page, '^R')).x);
        if (command === 'zsh') {
          const last = kb(page).getByRole('button', { name: /^ls -la$/ });
          await last.scrollIntoViewIfNeeded();
          const b = await last.boundingBox();
          if (!b) throw new Error('no chip');
          expect(b.x + b.width).toBeLessThan((await box(page, '^R')).x);
        }
      });
    }
  }

  test('sent as the finger lifts, unless it slid off, and Ctrl is let go', async ({ page }) => {
    const sent = await open(page);
    await key(page, '^R').tap();
    await key(page, '^O').tap();
    await expect.poll(() => sent).toEqual(['\x12', '\x0f']);
    const r = await box(page, '^R');
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width / 2, r.y - 60, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(sent).toHaveLength(2);
    const ctrl = key(page, 'Ctrl');
    await ctrl.tap();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'true');
    await key(page, '^R').tap();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => sent).toEqual(['\x12', '\x0f', '\x12']);
  });

  test('gone while candidates are shown, which take the whole band', async ({ page }) => {
    await open(page);
    await key(page, 'か').tap();
    await expect(key(page, '^R')).toHaveCount(0);
    await expect(key(page, '^O')).toHaveCount(0);
    await kb(page).getByRole('button', { name: /確定/ }).first().tap();
    await expect(key(page, '^R')).toBeVisible();
    await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).tap();
    await expect(key(page, '^R')).toBeVisible();
  });

  /**
   * Presses the middle of where `^O` is, `gap` ms after the band changed hands,
   * from inside the page: a press sent from here lands when the machine lets it.
   */
  const pressAfterTurn = (page: Page, to: 'keys' | 'candidates', gap: number, at: { x: number; y: number }) =>
    page.evaluate(({ to, gap, at }) => {
      const shown = () => [...document.querySelectorAll('[data-soft-keyboard] button')].some((b) => b.textContent === '^O');
      return new Promise<number>((resolve) => {
        const watch = new MutationObserver(() => {
          if (shown() !== (to === 'keys')) return;
          watch.disconnect();
          const turned = performance.now();
          setTimeout(() => {
            const el = document.elementFromPoint(at.x, at.y) as Element;
            const init = { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, pointerId: 9, pointerType: 'touch', isPrimary: true };
            const late = performance.now() - turned;
            el.dispatchEvent(new PointerEvent('pointerdown', init));
            el.dispatchEvent(new PointerEvent('pointerup', init));
            el.dispatchEvent(new MouseEvent('click', init));
            resolve(late);
          }, gap);
        });
        watch.observe(document.body, { subtree: true, childList: true, characterData: true });
      });
    }, { to, gap, at });

  test.describe('pressed just after the band changed hands', () => {
    for (const [gap, taken] of [[80, false], [300, false], [500, true]] as const) {
      const is = taken ? 'taken' : 'not';
      const middle = async (page: Page) => {
        const o = await box(page, '^O');
        return { x: o.x + o.width / 2, y: o.y + o.height / 2 };
      };

      test(`a press on ^O ${gap}ms after it came back in a candidate's place is ${is}`, measured(async (page) => {
        await page.setViewportSize({ width: 393, height: 727 });
        const sent = await open(page);
        const at = await middle(page);
        await key(page, '/').tap();
        await expect(key(page, '^O')).toHaveCount(0);
        await page.waitForTimeout(500);
        const press = pressAfterTurn(page, 'keys', gap, at);
        await page.touchscreen.tap(at.x, at.y);
        const late = await press;
        if (!taken) inTime(late);
        expect(sent.filter((s) => s.startsWith('/usage'))).toHaveLength(1);
        // Nor is it sent later.
        await page.waitForTimeout(600);
        const times = () => sent.filter((s) => s === '\x0f').length;
        expect(times()).toBe(taken ? 1 : 0);
        // The next press is its own.
        await key(page, '^O').tap();
        await expect.poll(times).toBe(taken ? 2 : 1);
      }));

      test(`a press on a candidate ${gap}ms after it came up in ^O's place is ${is}`, measured(async (page) => {
        await page.setViewportSize({ width: 393, height: 727 });
        const sent = await open(page);
        const at = await middle(page);
        const press = pressAfterTurn(page, 'candidates', gap, at);
        await key(page, '/').tap();
        const late = await press;
        if (!taken) inTime(late);
        await page.waitForTimeout(600);
        const times = () => sent.filter((s) => s.startsWith('/usage')).length;
        expect(times()).toBe(taken ? 1 : 0);
        if (taken) return;
        await page.touchscreen.tap(at.x, at.y);
        await expect.poll(times).toBe(1);
      }));
    }

    for (const width of [393, 360])
      for (const off of [1, 4, 8]) {
        test(`${width}px wide, two touches ${off}px left of ^R do not send it`, measured(async (page) => {
          await page.setViewportSize({ width, height: 727 });
          const sent = await open(page);
          const r = await box(page, '^R');
          const at = { x: r.x - off, y: r.y + r.height / 2 };
          // The browser gives a touch this near to the button, as it does a finger.
          await page.evaluate(() => {
            const shown = () => [...document.querySelectorAll('[data-soft-keyboard] button')].some((b) => b.textContent === '^R');
            const log = { turned: 0, late: 0, given: '' };
            Object.assign(window, { log });
            new MutationObserver(() => {
              if (!shown()) log.turned = 0;
              else if (!log.turned) log.turned = performance.now();
            }).observe(document.body, { subtree: true, childList: true, characterData: true });
            window.addEventListener('pointerdown', (e) => {
              log.late = e.timeStamp - log.turned;
              log.given = (e.target as Element).closest('button')?.textContent ?? '';
            }, true);
          });
          await key(page, '/').tap();
          await expect(key(page, '^R')).toHaveCount(0);
          await page.waitForTimeout(500);
          await page.touchscreen.tap(at.x, at.y);
          await page.waitForTimeout(80);
          await page.touchscreen.tap(at.x, at.y);
          const { late, given } = await page.evaluate(() => (window as unknown as { log: { late: number; given: string } }).log);
          inTime(late);
          expect(given).toBe('^R');
          await page.waitForTimeout(600);
          expect(sent.some((s) => s.startsWith('/'))).toBe(true);
          expect(sent.filter((s) => s === '\x12')).toEqual([]);
        }));
      }
  });

  test('candidates away from their place are taken at once', async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 727 });
    const sent = await open(page);
    const c = { x: 140, y: (await box(page, '^O')).y + 20 };
    const press = pressAfterTurn(page, 'candidates', 0, c);
    await key(page, '/').tap();
    await press;
    await expect.poll(() => sent.some((s) => s.startsWith('/compact'))).toBe(true);
  });

  test('the hint is left of them where there is room, and the first to go', async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 900 });
    await open(page);
    expect(await hintShows(page)).toBe(true);
    const h = await hint(page).boundingBox();
    if (!h) throw new Error('no hint');
    expect(h.x + h.width).toBeLessThanOrEqual((await box(page, '^R')).x);
    await page.setViewportSize({ width: 360, height: 800 });
    await expect(key(page, '^R')).toBeInViewport();
    expect(await hintShows(page)).toBe(false);
    await expect(key(page, '+ 画像')).toBeInViewport({ ratio: 1 });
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
  async function twice(page: Page, sent: string[], name: string, off: number, gap: number) {
    const k = await box(page, name);
    await key(page, '/').tap();
    await expect(kb(page).getByRole('button', { name: /^\/clear/ })).toBeVisible();
    await page.waitForTimeout(500);
    const given = await touchTwice(page, { x: k.x + k.width / 2, y: k.y - off }, gap);
    // The browser gives a touch this near to the key, as it does a finger.
    expect(given[1]).toBe(name);
    await expect.poll(() => sent.some((s) => s.startsWith('/'))).toBe(true);
    await page.waitForTimeout(PAST_DROPPING);
  }

  for (const [name, code] of [['^C', '\x03']])
    for (const off of [1, 4, 8])
      test(`${off}px above ${name} does not press it`, measured(async (page) => {
        test.skip(name === '^C' && off === 1, 'given to the key by the first touch already');
        const sent = await open(page);
        await twice(page, sent, name, off, 80);
        expect(sent.filter((s) => s === code)).toEqual([]);
        // The next one, on the key, is its own.
        await key(page, name).tap();
        await expect.poll(() => sent.filter((s) => s === code)).toHaveLength(1);
      }));

  test('is the key\'s again after a moment', async ({ page }) => {
    const sent = await open(page);
    await twice(page, sent, '^C', 4, 500);
    expect(sent.filter((s) => s === '\x03')).toHaveLength(1);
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
    { chip: 'git status', command: 'zsh', type: Array(8).fill('か'), picks: /^か{8}$/ },
  ])
    for (const [gap, taken] of [[80, false], [300, false], [500, true]] as const)
      test(`${chip} back in a candidate's place: touched ${gap}ms after, it is ${taken ? 'pressed' : 'not'}`, measured(async (page) => {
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

test('a tablet keeps them all in the row', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-tablet', "the tablet's keyboard");
  await open(page);
  const ys = await Promise.all([...ROW, '^R', '^O'].map(async (name) => Math.round((await box(page, name)).y)));
  expect(new Set(ys).size).toBe(1);
});
