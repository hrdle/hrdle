import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * Moving a block or a window: where it can be started from on each screen, and
 * what is asked of the server. The server's answer is not stubbed beyond being
 * one; what it does with a move is tested where the moves are.
 */

const id = (kind: string, n: number) => `${kind}:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = { createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z', state: 'idle' };
const shell = (n: number, w: number, area: object, isActive = false) => ({
  blockId: id('block', n), windowId: id('window', w), isActive, currentCommand: 'zsh', indicatorState: 'idle', area,
});
const WHOLE = { x: 0, y: 0, w: 1, h: 1 };

const ALPHA = {
  ...base,
  id: id('session', 1),
  name: 'alpha',
  activeWindowId: id('window', 1),
  windows: [
    { id: id('window', 1), label: '', blockCount: 2, active: true },
    { id: id('window', 2), label: 'notes', blockCount: 1, active: false },
  ],
  blocks: [
    shell(1, 1, { x: 0, y: 0, w: 0.5, h: 1 }, true),
    shell(2, 1, { x: 0.5, y: 0, w: 0.5, h: 1 }),
    shell(3, 2, WHOLE),
  ],
};
const BETA = { ...base, id: id('session', 2), name: 'beta', activeWindowId: id('window', 3), blocks: [shell(4, 3, WHOLE, true)] };
const MAIN = { ...base, id: id('session', 9), name: 'main', main: true, activeWindowId: id('window', 9), blocks: [shell(9, 9, WHOLE, true)] };

const isPhone = () => test.info().project.name === 'responsive-mobile';

const toggle = (page: Page, name: string) => page.getByRole('button', { name: `${name} の詳細を開く` });
/** A row of the list, which a tab of the same window has the name of too. */
const body = (page: Page, text: RegExp) =>
  page.getByRole('button', { name: text }).and(page.locator(':not([aria-expanded]):not([data-window-id])'));

/** What was asked of the server, as `[path, body]`. */
function moves(page: Page): Array<[string, unknown]> {
  const asked: Array<[string, unknown]> = [];
  page.on('request', (r) => {
    const path = decodeURIComponent(new URL(r.url()).pathname);
    if (r.method() === 'POST' && /\/(move|undo)$/.test(path)) asked.push([path, r.postDataJSON()]);
  });
  return asked;
}

async function openSheetFromList(page: Page): Promise<void> {
  await page.locator('[data-onboarding="session-list"]').first().click();
  await toggle(page, 'alpha').click();
  await body(page, /notes/).click({ button: 'right' });
  await page.getByTestId('menu-move').click();
  await expect(page.getByTestId('move-sheet')).toBeVisible();
}

test.describe('moving blocks', () => {
  test('the windows are a row of tabs on a tablet and a PC, and not on a phone', async ({ page }) => {
    await bootApp(page, { sessions: [ALPHA, BETA, MAIN] });
    const tabs = page.getByTestId('window-tabs');
    if (isPhone()) {
      await expect(tabs).toHaveCount(0);
      return;
    }
    await expect(tabs.locator('[data-window-id]')).toHaveCount(2);
    await expect(tabs.locator(`[data-window-id="${id('window', 2)}"]`)).toContainText('notes');
    await expect(page.getByTestId('new-window')).toBeVisible();
  });

  test('a tab dragged past the next one asks for the new order', async ({ page }) => {
    test.skip(isPhone(), 'there is no tab row');
    const asked = moves(page);
    await bootApp(page, { sessions: [ALPHA, BETA, MAIN] });
    const first = await page.locator(`[data-window-id="${id('window', 1)}"]`).boundingBox();
    const second = await page.locator(`[data-window-id="${id('window', 2)}"]`).boundingBox();
    if (!first || !second) throw new Error('not on screen');
    const y = first.y + first.height / 2;
    await page.mouse.move(first.x + first.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(second.x + second.width * 0.9, y, { steps: 8 });
    await expect(page.getByTestId('move-banner')).toBeVisible();
    await page.mouse.up();
    await expect.poll(() => asked).toEqual([
      [`/api/sessions/${ALPHA.id}/windows/${id('window', 1)}/move`, { to: { sessionId: ALPHA.id, beforeWindowId: null } }],
    ]);
  });

  test('Escape leaves everything where it was', async ({ page }) => {
    test.skip(isPhone(), 'there is no tab row');
    const asked = moves(page);
    await bootApp(page, { sessions: [ALPHA, BETA, MAIN] });
    const first = await page.locator(`[data-window-id="${id('window', 1)}"]`).boundingBox();
    if (!first) throw new Error('not on screen');
    await page.mouse.move(first.x + 20, first.y + 10);
    await page.mouse.down();
    await page.mouse.move(first.x + 60, first.y + 200, { steps: 6 });
    await expect(page.getByTestId('move-rail')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('move-rail')).toHaveCount(0);
    await page.mouse.up();
    expect(asked).toEqual([]);
  });

  test('a phone names each block on a tab a thumb can hold, with its lamp', async ({ page }) => {
    test.skip(!isPhone(), 'the tablet and the PC show every block of the window');
    await bootApp(page, { withSecondAgentPane: true });
    const tabs = page.getByTestId('pane-tabs').getByRole('tab');
    await expect(tabs).toHaveCount(2);
    for (const tab of await tabs.all()) {
      expect((await tab.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await expect(tab.locator('[data-lamp]')).toHaveCount(1);
    }
    // Lamps of one colour say a state only by where they are lit: the tab
    // writes it out there, and leaves it to the lamp everywhere else.
    const state = tabs.first().locator('[aria-hidden="true"]').last();
    await expect(state).toBeHidden();
    await page.evaluate(() => {
      document.documentElement.dataset.palette = 'mono';
    });
    await expect(state).toBeVisible();
    await expect(state).toHaveText(/^(Idle|Needs you|Working|Done · unseen)$/);
  });

  test('the sheet asks for the place it names, and never offers the main', async ({ page }) => {
    const asked = moves(page);
    await bootApp(page, { sessions: [ALPHA, BETA, MAIN] });
    await openSheetFromList(page);
    const sheet = page.getByTestId('move-sheet');
    await expect(sheet.locator('input[name="move-session"]')).toHaveCount(3);
    await expect(sheet.locator(`input[value="${MAIN.id}"]`)).toHaveCount(0);

    await sheet.locator('label', { hasText: 'beta' }).click();
    // A phone starts every session it moves to on a window of its own, picked
    // first or picked again.
    if (isPhone()) {
      await sheet.locator('label', { hasText: 'alpha' }).click();
      await sheet.locator('label', { hasText: 'beta' }).click();
      await expect(page.getByTestId('move-submit')).toContainText('新しいウィンドウ');
      await sheet.locator('label', { hasText: '同じウィンドウ' }).click();
    }
    await expect(page.getByTestId('move-submit')).toContainText('beta');
    const submit = await page.getByTestId('move-submit').boundingBox();
    const screen = page.viewportSize();
    expect((submit?.y ?? 0) + (submit?.height ?? 0)).toBeLessThanOrEqual(screen?.height ?? 0);
    await page.getByTestId('move-submit').click();
    await expect.poll(() => asked).toEqual([
      [
        `/api/sessions/${ALPHA.id}/blocks/${id('block', 3)}/move`,
        // A phone has no picture of the window to choose a side in, so the
        // block goes along its right edge.
        isPhone()
          ? { to: { sessionId: BETA.id, windowId: id('window', 3), side: 'right' } }
          : { to: { sessionId: BETA.id, blockId: id('block', 4), side: 'right' } },
      ],
    ]);
  });
});
