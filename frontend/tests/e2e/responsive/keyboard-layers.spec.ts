import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** The layers the mode key is flicked to: digits, symbols, and control keys with phrases. */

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

const MODE = 'かなと英字の切り替え';
const UP = [0, -36] as const;
const RIGHT = [36, 0] as const;
const DOWN = [0, 36] as const;
const LEFT = [-36, 0] as const;
const TAP = [0, 0] as const;

async function press(page: Page, face: string | RegExp, [dx, dy]: readonly [number, number] = TAP, held?: () => Promise<void>) {
  const at = face === MODE ? key(page, MODE) : kb(page).locator('button').filter({ hasText: face }).first();
  const b = await at.boundingBox();
  if (!b) throw new Error(`${face} is not on screen`);
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await held?.();
  await page.mouse.up();
}

test.describe('layers of the keyboard', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');
  test.beforeEach(async ({ page }, info) => {
    if (info.project.name === 'responsive-mobile') await page.setViewportSize({ width: 390, height: 844 });
  });
  const on = (page: Page) => page.addInitScript(() => localStorage.setItem('hrdle-keyboard-layer-flick', 'true'));

  test('digits and symbols go to the pane, and a tap goes back to the letters', async ({ page }, info) => {
    await on(page);
    const sent = await open(page);
    await press(page, MODE, UP, async () => {
      await expect(page.getByTestId('flick-pop').locator('[data-on]')).toHaveText('12');
      await page.screenshot({ path: info.outputPath('guide.png') });
    });
    await page.screenshot({ path: info.outputPath('digits.png') });
    for (const d of ['1', '0', '8']) await press(page, new RegExp(`^${d}`));
    await expect.poll(() => sent.join('')).toBe('108');
    await press(page, MODE, RIGHT);
    await page.screenshot({ path: info.outputPath('symbols.png') });
    await press(page, /^\{/);
    await press(page, /^\|/, LEFT);
    await expect.poll(() => sent.join('')).toBe('108{\\');
    await press(page, MODE);
    await press(page, /^か$/);
    await expect(page.getByTestId('preedit')).toHaveText('か');
  });

  test('shortcuts: control keys at once, a phrase without Enter, and a stop only by flick', async ({ page }, info) => {
    await on(page);
    const sent = await open(page);
    await press(page, MODE, DOWN);
    await page.screenshot({ path: info.outputPath('shortcuts.png') });
    await press(page, /^⇧Tab/);
    await press(page, /^\^U/);
    await press(page, /^\^U/, LEFT);
    await press(page, /^止める/);
    await page.waitForTimeout(150);
    await expect.poll(() => sent).toEqual(['\x1b[Z', '\x15', '\x17']);
    await press(page, /^止める/, LEFT);
    await press(page, 'git status');
    await press(page, '続けて');
    await expect.poll(() => sent.slice(3).join('')).toBe('\x03git status続けて');
  });

  test('one button changes to a PC keyboard and back', async ({ page }, info) => {
    await on(page);
    const sent = await open(page);
    const before = await kb(page).boundingBox();
    await key(page, 'PC の配列').click();
    await expect(kb(page).getByRole('button', { name: 'q', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('pc.png') });
    expect((await kb(page).boundingBox())?.height).toBeCloseTo(before?.height ?? 0, 0);
    const pc = async (name: string, way: readonly [number, number] = TAP) => {
      const b = await key(page, name).first().boundingBox();
      if (!b) throw new Error(`no ${name}`);
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2 + way[0], b.y + b.height / 2 + way[1], { steps: 3 });
      await page.mouse.up();
    };
    for (const c of ['l', 's', '-', 'a']) await pc(c);
    await kb(page).getByRole('button', { name: 'Shift', exact: true }).last().click();
    await pc('4');
    await pc('4');
    await pc('q', UP);
    await expect.poll(() => sent.join('')).toBe('ls-a$4Q');
    await key(page, 'Ctrl').click();
    await pc('c');
    await expect.poll(() => sent.at(-1)).toBe('\x03');
    // A layer opened from it comes back to it.
    await press(page, MODE, DOWN);
    await expect(kb(page).locator('button').filter({ hasText: /^⇧Tab/ })).toBeVisible();
    await press(page, MODE);
    await expect(key(page, 'q')).toBeVisible();
    // Kept on this device.
    expect(await page.evaluate(() => localStorage.getItem('hrdle-keyboard-pc-layout'))).toBe('true');
    await key(page, 'PC の配列').click();
    await press(page, /^か$/);
    await expect(page.getByTestId('preedit')).toHaveText('か');
    await page.screenshot({ path: info.outputPath('back.png') });
    // The candidates have its place while there are any.
    await expect(key(page, 'PC の配列')).toHaveCount(0);
    await kb(page).getByRole('button', { name: /確定|改行|Enter/ }).first().click();
    await page.waitForTimeout(450);
    await key(page, 'PC の配列').click();
    await press(page, MODE);
    await expect(kb(page).locator('button').filter({ hasText: /^か$/ })).toBeVisible();
  });

  test('in the chat a PC keyboard types too, and the band has room for the button', async ({ page }, info) => {
    await on(page);
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page, { withAgentPane: true });
    await openChatView(page);
    const draft = page.getByTestId('chat-composer').locator('textarea');
    await draft.click();
    await expect(kb(page)).toBeVisible();
    await key(page, 'PC の配列').click();
    await key(page, 'h').click();
    await key(page, 'i').click();
    await expect(draft).toHaveValue('hi');
    await page.screenshot({ path: info.outputPath('chat.png') });
    const [button, keyboard] = [await key(page, 'PC の配列').boundingBox(), await kb(page).boundingBox()];
    expect(button?.x).toBeGreaterThanOrEqual(keyboard?.x ?? 0);
    await press(page, MODE, DOWN);
    await press(page, 'git diff');
    await expect(draft).toHaveValue('higit diff');
  });

  test('the mode key has no flicks while the setting is off', async ({ page }) => {
    await open(page);
    await press(page, MODE, UP);
    await expect(kb(page).locator('button').filter({ hasText: /^abc/ })).toHaveCount(1);
  });

  test.describe('a back gesture that takes a flick at the side of the phone', () => {
    test.skip(() => test.info().project.name !== 'responsive-mobile', "the phone's back gesture");

    /** The system takes the finger, `seen` px after the page last heard of it, and goes back. */
    async function backFrom(page: Page, x: number, y: number, seen: number) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      if (seen) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + seen, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      await cdp.detach();
      await page.evaluate(() => history.back());
      await page.waitForTimeout(200);
    }
    const middle = async (page: Page, name: string) => {
      const b = await key(page, name).boundingBox();
      if (!b) throw new Error(`no ${name}`);
      return [b.x + b.width / 2, b.y + b.height / 2] as const;
    };
    const backs = (page: Page) => page.evaluate(() => (window as unknown as { backs: number }).backs);
    /** Heard after the keyboard's own listener, as the app's are. */
    const countBacks = (page: Page) =>
      page.evaluate(() => {
        const w = window as unknown as { backs: number };
        w.backs = 0;
        history.pushState({ n: 1 }, '');
        history.pushState({ n: 2 }, '');
        window.addEventListener('popstate', () => w.backs++);
      });

    for (const seen of [0, 12]) {
      test(`types the flick and stays on the screen, ${seen}px of it seen`, async ({ page }) => {
        await on(page);
        await open(page);
        await countBacks(page);
        await backFrom(page, ...(await middle(page, MODE)), seen);
        await expect(kb(page).locator('button').filter({ hasText: /^\{/ })).toBeVisible();
        expect(await backs(page)).toBe(0);
        expect(await page.evaluate(() => history.state)).toEqual({ n: 2 });
        // And again: the entry gone back to is still there to go back from.
        await backFrom(page, ...(await middle(page, '/')), seen);
        expect(await backs(page)).toBe(0);
      });
    }

    test('one begun beside a key does nothing, and one off the keyboard goes back', async ({ page }) => {
      await on(page);
      await open(page);
      await countBacks(page);
      const [, y] = await middle(page, MODE);
      await backFrom(page, 3, y, 0);
      expect(await backs(page)).toBe(0);
      await backFrom(page, 3, 200, 0);
      expect(await backs(page)).toBe(1);
    });

    test('goes back as ever while the setting is off, and the keys keep their places', async ({ page }) => {
      await open(page);
      await countBacks(page);
      await backFrom(page, ...(await middle(page, MODE)), 0);
      expect(await backs(page)).toBe(1);
      expect((await key(page, MODE).boundingBox())?.x).toBeCloseTo(5.25, 1);
    });

    test('the keys stand further off the sides', async ({ page }, info) => {
      await on(page);
      await open(page);
      for (const name of [MODE, 'Ctrl', '/']) expect((await key(page, name).boundingBox())?.x).toBeCloseTo(14, 1);
      await page.screenshot({ path: info.outputPath('margin.png') });
    });
  });
});
