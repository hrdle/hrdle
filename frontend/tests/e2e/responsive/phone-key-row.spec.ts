import { type Page, expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * The keys above the phone's letters. Eleven in one row were too narrow for
 * their labels, so two of them are at the right end of the band above it.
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
const ROW = ['Ctrl', 'Esc', 'Tab', '⇧Tab', '^C', '←', '→', '↑', '↓'];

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

test.describe('on a phone', () => {
  phoneOnly();

  for (const [width, height] of [[360, 640], [393, 727], [420, 900], [727, 393]] as const) {
    for (const command of ['claude', 'zsh']) {
      test(`${width}x${height}, ${command}: nine keys with room for their labels, and two over the last of them`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await open(page, command);
        const frame = await kb(page).boundingBox();
        if (!frame) throw new Error('no keyboard');
        const row = await Promise.all(ROW.map((name) => box(page, name)));
        expect(new Set(row.map((b) => Math.round(b.y))).size).toBe(1);
        for (const [i, name] of ROW.entries()) {
          expect(await labelRoom(page, name), name).toBeGreaterThan(name === 'Ctrl' ? 1 : 2);
          if (i > 0) expect(row[i].x, name).toBeGreaterThan(row[i - 1].x + row[i - 1].width);
        }
        for (const [side, below] of [['^R', '↑'], ['^O', '↓']]) {
          const [s, b] = [await box(page, side), await box(page, below)];
          expect(Math.abs(s.x - b.x), side).toBeLessThan(0.6);
          expect(Math.abs(s.width - b.width), side).toBeLessThan(0.6);
          expect(s.y + s.height).toBeLessThanOrEqual(b.y);
        }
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

test('a tablet keeps all eleven in the row', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-tablet', "the tablet's keyboard");
  await open(page);
  const ys = await Promise.all([...ROW, '^R', '^O'].map(async (name) => Math.round((await box(page, name)).y)));
  expect(new Set(ys).size).toBe(1);
});
