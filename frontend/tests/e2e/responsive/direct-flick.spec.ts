import { type Page, expect, test } from '@playwright/test';
import { coverFit } from '../../../../shared/pane-cover';
import type { PaneCover } from '../../../../shared/types';
import { answerSubscribe, bootApp } from './fixtures';

const ONE_PANE = {
  id: 'demo',
  name: 'demo',
  instanceId: 'demo-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastAccessedAt: '2026-01-01T00:00:00.000Z',
  state: 'idle',
  currentPath: '/home/dev/project',
  theme: 'default',
  blocks: [{ blockId: '%1', isActive: true, currentCommand: 'zsh', currentPath: '/home/dev/project' }],
};

/**
 * The terminal's keyboard, on the phone and the tablet, types straight into the
 * pane: no field to type into first, the word being composed drawn at the
 * pane's cursor, and Ctrl held on the keyboard itself.
 */

type Box = { x: number; y: number; width: number; height: number };

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const key = (page: Page, label: string) =>
  kb(page).locator('button').filter({ hasText: new RegExp(`^${label}$`) }).first();

test.describe('typing into the pane', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }, info) => {
    await page.addInitScript(() => {
      localStorage.setItem('hrdle-language', 'ja');
      // The tablet's keyboard is up as it was left; the phone's is asked for.
      localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
    });
    await bootApp(page);
    if (info.project.name === 'responsive-mobile') {
      await page.getByRole('button', { name: 'キーボードを表示' }).click();
    }
    await expect(kb(page)).toBeVisible();
  });

  test('there is no field between the keyboard and the pane', async ({ page }) => {
    await expect(page.locator('[data-onboarding="keyboard"] textarea, [data-docked-keyboard] textarea')).toHaveCount(0);
  });

  test('the word being composed is shown over the pane, and goes once committed', async ({ page }) => {
    await key(page, 'か').click();
    await key(page, 'な').click();
    await expect(page.getByTestId('preedit')).toHaveText('かな');
    // There alone: the band is the candidates'.
    await expect(kb(page).locator('span').filter({ hasText: /^かな$/ })).toHaveCount(0);
    await kb(page).getByRole('button', { name: /確定|改行|Enter/ }).first().click();
    await expect(page.getByTestId('preedit')).toHaveCount(0);
  });

  test('Ctrl is held for the next letter, then lets go', async ({ page }) => {
    const ctrl = kb(page).getByRole('button', { name: 'Ctrl', exact: true }).first();
    await ctrl.click();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'true');
    // Held, the keyboard shows letters whatever mode it was in.
    const letters = kb(page).locator('button').filter({ hasText: /^abc/ }).first();
    await expect(letters).toBeVisible();
    await letters.click();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'false');
    await expect(key(page, 'か')).toBeVisible();
    await expect(page.getByTestId('preedit')).toHaveCount(0);
  });
  test('the OS key hands the pane to the system keyboard, and back', async ({ page }) => {
    const field = page.locator('.xterm-helper-textarea').first();
    await kb(page).getByRole('button', { name: 'OS のキーボード' }).click();
    await expect(kb(page)).toHaveCount(0);
    await expect(field).toBeFocused();
    expect(await field.getAttribute('inputmode')).toBeNull();
    await page.getByRole('button', { name: 'Hrdle のキーボードに戻す' }).click();
    await expect(kb(page)).toBeVisible();
    expect(await field.getAttribute('inputmode')).toBe('none');
  });
  test('a hardware key after the OS key goes on typing into the pane', async ({ page }) => {
    const field = page.locator('.xterm-helper-textarea').first();
    await kb(page).getByRole('button', { name: 'OS のキーボード' }).click();
    await expect(field).toBeFocused();
    await page.keyboard.type('pqr');
    await page.waitForTimeout(300);
    await expect(field).toBeFocused();
    expect(await field.getAttribute('readonly')).toBeNull();
    await expect(page.getByRole('button', { name: 'Hrdle のキーボードに戻す' })).toBeVisible();
  });

  test('an image that fails to upload says so', async ({ page }) => {
    await page.route('**/api/images', (route) => route.fulfill({ status: 500, json: { error: 'disk full' } }));
    const chooser = page.waitForEvent('filechooser');
    await kb(page).getByRole('button', { name: /^(\+ 画像|画像を添付)$/ }).click();
    await (await chooser).setFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('x') });
    await expect(page.getByText(/disk full|アップロード/).first()).toBeVisible();
  });

  test('a key Ctrl does not apply to lets it go, and an arrow takes it', async ({ page }) => {
    const ctrl = kb(page).getByRole('button', { name: 'Ctrl', exact: true }).first();
    await ctrl.click();
    await flickArrow(page, -30, 0);
    await expect(ctrl).toHaveAttribute('aria-pressed', 'false');
    await ctrl.click();
    await kb(page).getByRole('button', { name: 'Esc', exact: true }).click();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'false');
  });

  test('paste stays offered once something has been typed', async ({ page }) => {
    const paste = kb(page).getByRole('button', { name: '貼り付け', exact: true });
    await expect(paste).toBeVisible();
    await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).click();
    await kb(page).locator('button').filter({ hasText: /^abc/ }).click();
    await expect(paste).toBeVisible();
  });
});

const arrows = (page: Page) => kb(page).getByRole('button', { name: '矢印（動かす向きにフリック）', exact: true });

/** Slides from the middle of the arrows key by (dx, dy), and lifts after `held`. */
async function flickArrow(page: Page, dx: number, dy: number, held?: () => Promise<unknown>) {
  const box = (await arrows(page).boundingBox()) as Box;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await held?.();
  await page.mouse.up();
}

/** The keyboard typing into the one pane; what it sends goes into `sent`, decoded. */
async function openTyping(page: Page, sent: string[]) {
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
  });
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [ONE_PANE] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe' && msg.sessionId === ONE_PANE.id) {
        answerSubscribe(ws, msg, ['%1']);
        ws.send(
          JSON.stringify({
            type: 'layout',
            sessionId: ONE_PANE.id,
            layout: { type: 'leaf', x: 0, y: 0, width: 100, height: 30, blockId: 1 },
            zoomedPaneId: null,
            coverApplied: true,
          }),
        );
      } else if (msg.type === 'input') {
        sent.push(Buffer.from(msg.data, 'base64').toString());
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
      }
    });
  });
  await bootApp(page, { sessions: [ONE_PANE], ownsWebSocket: true });
  if (test.info().project.name === 'responsive-mobile') {
    await page.getByRole('button', { name: 'キーボードを表示' }).click();
  }
  await expect(kb(page)).toBeVisible();
}

test.describe('Ctrl on an arrow', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  // What the keyboard sent the pane, decoded.
  let sent: string[] = [];

  test.beforeEach(async ({ page }) => {
    sent = [];
    await openTyping(page, sent);
  });

  test('held to a side, it goes on moving by words', async ({ page }) => {
    const ctrl = kb(page).getByRole('button', { name: 'Ctrl', exact: true }).first();
    await ctrl.click();
    let held = 0;
    await flickArrow(page, -30, 0, async () => {
      await expect.poll(() => sent.length, { timeout: 3_000 }).toBeGreaterThanOrEqual(4);
      held = sent.length;
    });
    expect(new Set(sent)).toEqual(new Set(['\x1b[1;5D']));
    await expect(ctrl).toHaveAttribute('aria-pressed', 'false');
    // Let go, it stops, and the next flick is a plain arrow. One more may have gone out before the finger lifted.
    await page.waitForTimeout(300);
    const count = sent.length;
    expect(count - held).toBeLessThanOrEqual(1);
    await flickArrow(page, -30, 0);
    await expect.poll(() => sent.slice(count)).toEqual(['\x1b[D']);
  });

  test('tapped or held without a side, it sends nothing and Ctrl stays held', async ({ page }) => {
    const ctrl = kb(page).getByRole('button', { name: 'Ctrl', exact: true }).first();
    await ctrl.click();
    await flickArrow(page, 0, 0);
    await flickArrow(page, 4, 4, () => page.waitForTimeout(700));
    await expect(ctrl).toHaveAttribute('aria-pressed', 'true');
    expect(sent).toEqual([]);
    await flickArrow(page, 0, -30);
    await expect.poll(() => sent).toEqual(['\x1b[1;5A']);
  });
});

test.describe('the arrows key', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  let sent: string[] = [];
  test.beforeEach(async ({ page }) => {
    sent = [];
    await openTyping(page, sent);
  });

  test('goes to the side it is flicked to, once', async ({ page }) => {
    for (const [dx, dy] of [[-30, 0], [0, -30], [30, 0], [0, 30]]) await flickArrow(page, dx, dy);
    await expect.poll(() => sent).toEqual(['\x1b[D', '\x1b[A', '\x1b[C', '\x1b[B']);
    await page.waitForTimeout(600);
    expect(sent).toHaveLength(4);
  });

  for (const [name, end] of [
    ['the system takes the press back', (page: Page) => arrows(page).dispatchEvent('pointercancel', { pointerId: 21, bubbles: true })],
    ['the keyboard gives way to the system\'s', (page: Page) => kb(page).getByRole('button', { name: /^OS|システム/ }).first().dispatchEvent('click')],
  ] as const) {
    test(`held, it stops once ${name}`, async ({ page }) => {
      const press = { pointerId: 21, pointerType: 'touch', bubbles: true, cancelable: true, clientY: 300 };
      await arrows(page).dispatchEvent('pointerdown', { ...press, clientX: 300 });
      await arrows(page).dispatchEvent('pointermove', { ...press, clientX: 330 });
      await expect.poll(() => sent.length).toBeGreaterThanOrEqual(2);
      await end(page);
      await expect(page.getByTestId('flick-pop')).toHaveCount(0);
      await page.waitForTimeout(100);
      const count = sent.length;
      await page.waitForTimeout(400);
      expect(sent).toHaveLength(count);
    });
  }

  test('turned while held, it goes the new way, and brought back to the middle it stops', async ({ page }) => {
    const box = (await arrows(page).boundingBox()) as Box;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await flickArrow(page, 0, 30, async () => {
      await expect.poll(() => sent.length).toBeGreaterThanOrEqual(2);
      const downs = sent.length;
      await page.mouse.move(x + 40, y);
      await expect.poll(() => sent.includes('\x1b[C')).toBe(true);
      expect(sent.slice(0, downs).every((s) => s === '\x1b[B')).toBe(true);
      await page.mouse.move(x, y);
      await page.waitForTimeout(100);
      const all = sent.length;
      await page.waitForTimeout(600);
      expect(sent).toHaveLength(all);
      sent.length = 0;
    });
    await page.waitForTimeout(200);
    expect(sent).toEqual([]);
  });
});

test.describe('a phone held sideways', () => {
  test.skip(() => test.info().project.name !== 'responsive-mobile', 'phones only');

  const PORTRAIT = { width: 393, height: 727 };
  const LANDSCAPE = { width: 802, height: 340 };
  const slot = (page: Page) => page.locator('[data-docked-keyboard]');
  const show = (page: Page) => page.getByRole('button', { name: 'キーボードを表示' });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('hrdle-language', 'ja');
      localStorage.setItem('hrdle-tablet-keyboard-size', 'large');
    });
  });

  test('its keyboard is placed as the tablet is, clear of the header at any size', async ({ page }) => {
    await page.setViewportSize(LANDSCAPE);
    await bootApp(page);
    await expect(slot(page)).toHaveCount(0);
    await show(page).click();
    await expect(slot(page)).toHaveAttribute('data-docked-keyboard', 'bottom-right');
    await expect(show(page)).toHaveCount(0);
    await expect
      .poll(async () => (await slot(page).boundingBox())?.y ?? 0)
      .toBeGreaterThanOrEqual(51);
    const box = await slot(page).boundingBox();
    expect(Math.round((box?.x ?? 0) + (box?.width ?? 0))).toBe(LANDSCAPE.width);
    await key(page, 'か').click();
    await expect(page.getByTestId('preedit')).toHaveText('か');
  });

  test('the rows of the strip that opened it go to the terminal', async ({ page }) => {
    const sizes: { cols: number; rows: number }[] = [];
    await page.setViewportSize(LANDSCAPE);
    await page.routeWebSocket('**/ws/**', (ws) => {
      ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [ONE_PANE] }));
      ws.send(JSON.stringify({ type: 'ready' }));
      const layout = (cols: number, rows: number, cover?: PaneCover) => {
        const rect = { x: 0, y: 0, width: cols, height: rows };
        const fit = coverFit(rect, cols, rows, cover);
        ws.send(
          JSON.stringify({
            type: 'layout',
            sessionId: ONE_PANE.id,
            layout: { type: 'leaf', ...rect, blockId: 1, ...(fit ? { fit } : {}) },
            zoomedPaneId: null,
            coverApplied: true,
          }),
        );
      };
      ws.onMessage((data) => {
        const msg = JSON.parse(String(data));
        if (msg.type === 'subscribe' && msg.sessionId === ONE_PANE.id) {
          answerSubscribe(ws, msg, ['%1']);
          layout(100, 30);
        } else if (msg.type === 'resize') {
          sizes.push({ cols: msg.cols, rows: msg.rows });
          layout(msg.cols, msg.rows, msg.cover);
        } else if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
        }
      });
    });
    await bootApp(page, { sessions: [ONE_PANE], ownsWebSocket: true });
    await expect.poll(() => sizes.length).toBeGreaterThan(0);
    await page.waitForTimeout(1_000);
    const before = sizes[sizes.length - 1];
    await show(page).click();
    // The strip is 44px, two rows or more at the default size.
    await expect.poll(() => sizes[sizes.length - 1].rows).toBeGreaterThanOrEqual(before.rows + 2);
    expect(sizes[sizes.length - 1].cols).toBe(before.cols);
  });

  test('turning it moves an open keyboard between the two places', async ({ page }) => {
    await page.setViewportSize(PORTRAIT);
    await bootApp(page);
    await show(page).click();
    await expect(kb(page)).toBeVisible();
    await expect(slot(page)).toHaveCount(0);
    await page.setViewportSize(LANDSCAPE);
    await expect(slot(page)).toBeVisible();
    await expect(kb(page)).toHaveCount(1);
    await page.setViewportSize(PORTRAIT);
    await expect(slot(page)).toHaveCount(0);
    await expect(kb(page)).toBeVisible();
  });
});
