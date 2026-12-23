import { type Locator, type Page, expect, test } from '@playwright/test';
import { actionTestId } from '../../../src/actions/sessionActions';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView, showConversation } from './fixtures';

/**
 * One way to put Hrdle's keyboard away wherever it is up: a finger swiping the
 * screen. The band says so until it has been done a few times. A tablet's
 * terminal keeps its keyboard up while it is scrolled, and says its button.
 */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const hint = (page: Page) => page.locator('[data-put-away-hint]');
const key = (page: Page, label: string) =>
  kb(page).locator('button').filter({ hasText: new RegExp(`^${label}$`) }).first();
const composer = (page: Page) => page.getByTestId('chat-composer');
const field = (page: Page) => composer(page).locator('textarea');

/** A real finger, so the page scrolls (or not) as it does on a device. `rest`: how long it lies still first. */
async function swipe(page: Page, on: Locator | { x: number; y: number }, dx: number, dy: number, rest = 0) {
  let from: { x: number; y: number };
  if ('x' in on) from = on;
  else {
    const b = await on.boundingBox();
    if (!b) throw new Error('nothing to swipe');
    from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined || y === undefined ? [] : [{ x, y }] });
  await send('touchStart', from.x, from.y);
  if (rest) await page.waitForTimeout(rest);
  for (let i = 1; i <= 8; i++) await send('touchMove', from.x + (dx * i) / 8, from.y + (dy * i) / 8);
  // Lifted at rest: a fling would swallow the tap that follows it.
  await page.waitForTimeout(150);
  await send('touchMove', from.x + dx, from.y + dy);
  await send('touchEnd');
  await cdp.detach();
}

/**
 * A slow finger, a pixel at a time. Made in the page: the browser folds touches
 * sent to it into one longer step a frame, which hides what small steps do.
 */
async function creep(page: Page, at: { x: number; y: number }, dy: number) {
  await page.evaluate(
    async ({ x, y, dy }) => {
      const target = document.elementFromPoint(x, y);
      if (!target) throw new Error('nothing to touch');
      const send = (type: string, to: number) => {
        const touch = new Touch({ identifier: 1, target, clientX: x, clientY: to });
        const touches = type === 'touchend' ? [] : [touch];
        target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches, targetTouches: touches, changedTouches: [touch] }));
      };
      send('touchstart', y);
      for (let i = 1; i <= dy; i++) {
        await new Promise((done) => setTimeout(done, 8));
        send('touchmove', y + i);
      }
      send('touchend', y + dy);
    },
    { ...at, dy },
  );
}

const turns = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? 'assistant' : 'user',
    timestamp: '2026-01-01T00:00:00.000Z',
    content: `turn ${i} ${'words '.repeat(30)}`,
  })) as ConversationMessage[];

/** Every step of the tour by its own button, which a keyboard over it would not let through. */
async function walkTour({ page }: { page: Page }) {
  await bootApp(page);
  await page.addInitScript(() => localStorage.removeItem('hrdle-onboarding-completed'));
  await page.reload();
  const seen: string[] = [];
  const next = page.getByRole('button', { name: '次へ', exact: true });
  const tip = page.getByTestId('onboarding-tooltip');
  await expect(next).toBeVisible({ timeout: 10_000 });
  for (let i = 0; i < 12 && (await next.isVisible()); i++) {
    const said = page.getByText(/キーの上の帯の「\+ 画像」/);
    if (await said.isVisible()) {
      seen.push(await said.innerText());
      const [t, k] = [await tip.boundingBox(), await kb(page).first().boundingBox()];
      if (!t || !k) throw new Error('no tooltip or keyboard');
      expect(t.x + t.width <= k.x || k.x + k.width <= t.x || t.y + t.height <= k.y || k.y + k.height <= t.y).toBe(true);
      await page.screenshot({ path: test.info().outputPath('tour.png') });
    }
    await next.tap({ timeout: 5000 });
    await page.waitForTimeout(400);
  }
  expect(seen).toHaveLength(1);
  expect(seen[0]).toContain(test.info().project.name === 'responsive-tablet' ? 'このボタンで出し入れ' : 'ターミナルの画面をタップ');
}

test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
});

test.describe('in the chat', () => {
  test.beforeEach(async ({ page }) => {
    await bootApp(page, { withAgentPane: true });
    await openChatView(page);
    await showConversation(page, turns(30));
    await field(page).tap();
    await expect(kb(page)).toHaveCount(1);
  });

  /** A point in the conversation, clear of the keyboard wherever it sits. */
  const conversation = async (page: Page) => {
    const b = await composer(page).boundingBox();
    if (!b) throw new Error('no composer');
    return { x: b.x + 60, y: b.y - 120 };
  };

  test('a swipe over the conversation puts it away, and what was being written stays', async ({ page }) => {
    await expect(hint(page)).toHaveText('画面をなぞってしまう');
    await key(page, 'か').tap();
    await kb(page).getByRole('button', { name: /確定/ }).first().tap();
    await key(page, 'な').tap();
    await swipe(page, await conversation(page), 0, 80);
    await expect(kb(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue('かな');
    await field(page).tap();
    await expect(kb(page)).toHaveCount(1);
    await expect(field(page)).toHaveValue('かな');
  });

  test('a slow swipe puts it away too', async ({ page }) => {
    await creep(page, await conversation(page), 60);
    await expect(kb(page)).toHaveCount(0);
  });

  test('a reply scrolling the conversation by itself leaves it up', async ({ page }) => {
    await showConversation(page, turns(40), 'conversation-update');
    await expect(page.getByText('turn 39', { exact: false })).toBeInViewport({ timeout: 10_000 });
    await page.waitForTimeout(500);
    await expect(kb(page)).toHaveCount(1);
    await expect(field(page)).toBeFocused();
  });

  test('a swipe in the field, along the band or sideways leaves it up', async ({ page }) => {
    await swipe(page, field(page), 0, -40);
    await swipe(page, hint(page), -80, 0);
    await swipe(page, hint(page), 0, -60);
    await swipe(page, await conversation(page), 120, 6);
    await page.waitForTimeout(500);
    await expect(kb(page)).toHaveCount(1);
    await expect(field(page)).toBeFocused();
  });

  test('a tap outside still puts it away, and the hint goes after three swipes', async ({ page }) => {
    const at = await conversation(page);
    await page.touchscreen.tap(at.x, at.y);
    await expect(kb(page)).toHaveCount(0);
    for (let i = 0; i < 3; i++) {
      await field(page).tap();
      await expect(hint(page)).toHaveCount(1);
      await swipe(page, await conversation(page), 0, 80);
      await expect(kb(page)).toHaveCount(0);
    }
    await field(page).tap();
    await expect(kb(page)).toHaveCount(1);
    await expect(hint(page)).toHaveCount(0);
  });

  test('a finger that rested first leaves it up', async ({ page }) => {
    await swipe(page, await conversation(page), 24, 60, 600);
    await page.waitForTimeout(500);
    await expect(kb(page)).toHaveCount(1);
  });

  test('a swipe while text is selected leaves it up', async ({ page }) => {
    const at = await conversation(page);
    // In one go with the selection, which a redraw in between would take away.
    const selected = await page.evaluate(({ x, y }) => {
      const target = document.elementFromPoint(x, y);
      const text = [...document.querySelectorAll('p')].findLast((el) => el.textContent?.includes('words'));
      if (!target || !text) throw new Error('no conversation');
      getSelection()?.selectAllChildren(text);
      const send = (type: string, to: number) => {
        const touches = [new Touch({ identifier: 1, target, clientX: x, clientY: to })];
        target.dispatchEvent(new TouchEvent(type, { bubbles: true, touches, changedTouches: touches }));
      };
      send('touchstart', y);
      send('touchmove', y + 40);
      return String(getSelection());
    }, at);
    expect(selected).toContain('words');
    await page.waitForTimeout(500);
    await expect(kb(page)).toHaveCount(1);
  });

  test('a long prompt leaves some of the conversation to swipe, and the whole screen none', async ({ page }) => {
    await expect(hint(page)).toBeVisible();
    await field(page).fill('line\n'.repeat(12));
    await expect(hint(page)).toBeVisible();
    await composer(page).getByRole('button', { name: '全画面で書く' }).tap();
    await expect(hint(page)).toBeHidden();
    await expect(kb(page)).toHaveCount(1);
    await composer(page).getByRole('button', { name: 'チャットに戻る' }).tap();
    // Not emptied: `fill('')` presses Delete, which reads as a hardware keyboard.
    await field(page).fill('short');
    await expect(hint(page)).toBeVisible();
  });

  test('candidates have the band to themselves', async ({ page }) => {
    await key(page, 'か').tap();
    await expect(hint(page)).toHaveCount(0);
    await kb(page).getByRole('button', { name: /確定/ }).first().tap();
    await expect(hint(page)).toHaveCount(1);
  });
});

test.describe('in a dialog', () => {
  test('a swipe over its list puts it away and scrolls, and the name stays', async ({ page }) => {
    await bootApp(page);
    await page.locator('[data-onboarding="session-list"]').first().click();
    await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
    const name = page.getByTestId('place-field').filter({ visible: true });
    await name.tap();
    await expect(hint(page)).toHaveText('画面をなぞってしまう');
    await key(page, 'か').tap();
    await swipe(page, page.getByRole('heading', { name: '新規セッション' }), 0, 60);
    await expect(kb(page)).toHaveCount(0);
    await expect(name).toHaveValue('か');
    await expect(name).toBeVisible();
  });
});

test.describe('in the terminal', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-floating-keyboard-visible', 'true'));
    await bootApp(page);
  });

  const terminal = (page: Page) => page.locator('.xterm').first();

  test('a phone puts it away by a swipe, and takes the word up again', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-mobile', 'phones only');
    // Wide enough for the hint beside the keys at the band's end.
    await page.setViewportSize({ width: 420, height: 780 });
    await terminal(page).tap();
    await expect(hint(page)).toHaveText('画面をなぞってしまう');
    // Beside what the band scrolls, not over it, nor over those keys.
    const band = await kb(page).locator('.overflow-x-auto').first().boundingBox();
    const at = await hint(page).boundingBox();
    const next = await kb(page).getByRole('button', { name: '^R', exact: true }).boundingBox();
    expect(at && band && next && at.y < band.y + band.height && at.x >= band.x + band.width && at.x + at.width <= next.x).toBe(true);
    await key(page, 'か').tap();
    await key(page, 'な').tap();
    await swipe(page, terminal(page), 0, 80);
    await expect(kb(page)).toHaveCount(0);
    await terminal(page).tap();
    await expect(page.getByTestId('preedit')).toHaveText('かな');
  });

  test('a phone puts it away by a slow swipe too', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-mobile', 'phones only');
    await terminal(page).tap();
    await expect(kb(page)).toHaveCount(1);
    const b = await terminal(page).boundingBox();
    if (!b) throw new Error('no terminal');
    await creep(page, { x: b.x + 100, y: b.y + 60 }, 60);
    await expect(kb(page)).toHaveCount(0);
  });

  /** Two fingers over the terminal, apart by `from` and then by `to`, lifted one after the other. */
  async function pinch(page: Page, from: number, to: number) {
    const b = await terminal(page).boundingBox();
    if (!b) throw new Error('no terminal');
    const cdp = await page.context().newCDPSession(page);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', apart?: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: apart === undefined ? [] : [-1, 1].map((side, id) => ({ x: b.x + b.width / 2 + (side * apart) / 2, y: b.y + 80, id })),
      });
    await send('touchStart', from);
    for (let i = 1; i <= 8; i++) await send('touchMove', from + ((to - from) * i) / 8);
    await send('touchEnd');
    await cdp.detach();
  }

  test('a pinch neither brings it up nor puts it away', async ({ page }, info) => {
    test.skip(info.project.name === 'responsive-pc', 'touch screens only');
    const size = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => /font-?size/i.test(k)).map(([, v]) => v).join());
    const phone = info.project.name === 'responsive-mobile';
    if (!phone) await page.getByTestId('action-keyboard').tap();
    await expect(kb(page)).toHaveCount(0);
    const before = await size();
    await pinch(page, 80, 160);
    await expect.poll(size).not.toBe(before);
    await page.waitForTimeout(500);
    await expect(kb(page)).toHaveCount(0);

    if (phone) await terminal(page).tap();
    else await page.getByTestId('action-keyboard').tap();
    await expect(kb(page)).toHaveCount(1);
    const spread = await size();
    await pinch(page, 160, 80);
    await expect.poll(size).not.toBe(spread);
    await page.waitForTimeout(500);
    await expect(kb(page)).toHaveCount(1);
  });

  test('a tablet keeps it up through a swipe, and names its button', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-tablet', 'tablets only');
    await expect(hint(page)).toHaveText('でしまう');
    await swipe(page, { x: 200, y: 300 }, 0, 120);
    await page.waitForTimeout(500);
    await expect(kb(page)).toHaveCount(1);
    const control = page.getByTestId('action-keyboard');
    for (let i = 0; i < 3; i++) {
      await control.tap();
      await expect(kb(page)).toHaveCount(0);
      await control.tap();
      await expect(kb(page)).toHaveCount(1);
    }
    await expect(hint(page)).toHaveCount(0);
  });
});

test.describe('in the files', () => {
  const TEXT = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');

  test.beforeEach(async ({ page }) => {
    await bootApp(page);
    await page.route('**/api/files/**', async (route) => {
      const url = new URL(route.request().url());
      const at = '2026-01-01T00:00:00.000Z';
      const entry = (name: string, type: 'file' | 'directory') => ({
        name, path: `/home/dev/project/${name}`, type, size: TEXT.length, modifiedAt: at, isHidden: false, extension: type === 'file' ? 'txt' : '',
      });
      const body = url.pathname.endsWith('/list')
        ? { path: '/home/dev/project', parentPath: '/home/dev', files: [entry('alpha', 'directory'), entry('alps', 'directory'), entry('long.txt', 'file')] }
        : url.pathname.endsWith('/read')
          ? { file: { path: '/home/dev/project/long.txt', content: TEXT, encoding: 'utf-8', mimeType: 'text/plain', size: TEXT.length, truncated: false, hash: 'h0' } }
          : url.pathname.endsWith('/changes') ? { changes: [] } : {};
      await route.fulfill({ json: body }).catch(() => {});
    });
    const files = page.getByTestId(actionTestId('files')).first();
    const menu = page.getByTestId(actionTestId('block-menu')).first();
    await files.or(menu).first().waitFor();
    if (!(await files.isVisible())) await menu.tap();
    await files.tap();
  });

  test('a swipe in the text being edited scrolls it and leaves the keyboard up, with no hint', async ({ page }) => {
    await page.getByText('long.txt', { exact: true }).first().tap();
    await page.getByRole('button', { name: '編集', exact: true }).tap();
    const text = page.getByTestId('file-editor').locator('textarea');
    await expect(text).toHaveValue(TEXT);
    const b = await page.getByTestId('file-editor').boundingBox();
    if (!b) throw new Error('no editor');
    await page.touchscreen.tap(b.x + 100, b.y + 60);
    await expect(kb(page).last()).toBeVisible();
    const up = page.locator('[data-field-keyboard]');
    await expect(up).toHaveCount(1);
    await expect(up.locator('[data-put-away-hint]')).toBeHidden();
    await swipe(page, { x: b.x + 100, y: b.y + 130 }, 0, -80);
    await page.waitForTimeout(500);
    await expect(up).toHaveCount(1);
    await expect(text).toBeFocused();
  });

  test('a swipe on the paths offered leaves it up, on the rest of the sheet puts it away', async ({ page }) => {
    await page.getByRole('button', { name: '移動', exact: true }).tap();
    const path = page.locator('#file-jump-path');
    await path.tap();
    await path.fill('/home/dev/project/al');
    const offered = page.locator('[data-keeps-keyboard]').filter({ hasText: 'alps/' });
    await expect(offered).toBeVisible();
    const up = page.locator('[data-field-keyboard]');
    await expect(up).toHaveCount(1);
    await swipe(page, offered, 0, -40);
    await page.waitForTimeout(500);
    await expect(up).toHaveCount(1);
    await swipe(page, page.getByText('フォルダへ移動', { exact: true }), 0, 60);
    await expect(up).toHaveCount(0);
    await expect(path).toHaveValue('/home/dev/project/al');
  });
});

test('the answer field of a question card has the hint where there is a conversation to swipe', async ({ page }) => {
  const at = '2026-01-01T00:00:00.000Z';
  const pane = { blockId: '%1', isActive: true, agent: 'claude', agentSessionId: 'sess-1', currentCommand: 'claude', indicatorState: 'waiting_input', statusSince: at };
  await bootApp(page, {
    sessions: [{ createdAt: at, lastAccessedAt: at, state: 'idle', id: 'demo', name: 'demo', currentPath: '/home/dev/project', agent: 'claude', agentSessionId: 'sess-1', blocks: [pane] }],
  });
  await page.route(/\/question$/, (r) =>
    r.fulfill({
      json: {
        status: 'question',
        question: { questionId: 'q1', agent: 'claude', question: 'Which ones?', multiSelect: true, options: [{ index: 0, label: 'users' }, { index: 1, label: 'Type something', freeText: true }] },
      },
    }),
  );
  await openChatView(page, { timeout: 3000 }).catch(() => {});
  const card = page.getByTestId('chat-question');
  await card.getByRole('button', { name: /Type something/ }).tap();
  await card.getByRole('textbox').tap();
  await expect(kb(page)).toHaveCount(1);
  // On a phone the card takes the conversation's place, so there is nothing to swipe.
  if (test.info().project.name === 'responsive-mobile') await expect(hint(page)).toBeHidden();
  else await expect(hint(page)).toBeVisible();
});

test.describe('on a phone held sideways', () => {
  test.skip(() => test.info().project.name !== 'responsive-mobile', 'a phone only');
  test.use({ viewport: { width: 851, height: 393 }, screen: { width: 851, height: 393 } });

  test('a dialog draws the keyboard too small for the hint to be read', async ({ page }) => {
    // The new session's fields stand beside a keyboard as tall as the screen, so only the small size is this small there.
    await page.addInitScript(() => localStorage.setItem('hrdle-tablet-keyboard-size', 'small'));
    await bootApp(page);
    await page.locator('[data-onboarding="session-list"]').first().click();
    await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
    await page.getByTestId('place-field').filter({ visible: true }).tap();
    await expect(kb(page).last()).toBeVisible();
    await expect(page.locator('[data-tiny-keyboard]')).toHaveCount(1);
    await expect(page.locator('[data-tiny-keyboard] [data-put-away-hint]')).toBeHidden();
  });

  test('the tour can be walked to its end beside the keyboard', walkTour);
});

test('the tour says how the keyboard comes up on this screen, once, and keeps clear of it', walkTour);
