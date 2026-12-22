import { expect, test, type Page } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/**
 * The dashboard beside the panes goes to the left or the right by its header,
 * and what sits over or beside it follows.
 */

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x + a.width > b.x + 1 && a.x < b.x + b.width - 1 && a.y + a.height > b.y + 1 && a.y < b.y + b.height - 1;

const panel = (page: Page) => page.locator('[data-dashboard-panel]');
const handle = (page: Page) => page.locator('[data-dashboard-handle]');
const pane = (page: Page) => page.locator('[data-block-id]').first();
const box = async (l: ReturnType<Page['locator']>) => (await l.boundingBox()) as Box;
const side = (page: Page) => page.evaluate(() => localStorage.getItem('hrdle-dashboard-side'));

async function open(page: Page, storage: Record<string, string> = {}) {
  await page.addInitScript((entries) => {
    for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
  }, { 'hrdle-language': 'en', 'hrdle-floating-keyboard-visible': 'false', ...storage });
  await bootApp(page, { withAgentPane: true });
  await pane(page).waitFor();
  // Not the shortcut: a hardware key puts the panes' keyboard away.
  await page.getByTestId('action-dashboard').click();
  await expect(panel(page)).toBeVisible();
}

async function drag(page: Page, from: { x: number; y: number }, toX: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(toX, from.y, { steps: 8 });
  await page.mouse.up();
}

test.describe('the dashboard beside the panes', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 700, "a phone's takes the whole screen");

  test('dragged by its header it settles at the left, and stays there after a reload', async ({ page }) => {
    await open(page);
    const width = page.viewportSize()?.width ?? 0;
    const right = await box(panel(page));
    const paneBefore = await box(pane(page));
    expect(Math.round(right.x + right.width)).toBe(width);

    // By the title, not only by the handle.
    const title = await box(panel(page).getByRole('heading', { name: 'Dashboard' }));
    await drag(page, { x: title.x + 20, y: title.y + 5 }, 60);
    await expect(panel(page)).toHaveAttribute('data-dashboard-panel', 'left');
    const left = await box(panel(page));
    expect(left.x).toBe(0);
    const paneAfter = await box(pane(page));
    expect(Math.round(paneAfter.x)).toBe(Math.round(left.width));
    expect(Math.round(paneAfter.width)).toBe(Math.round(paneBefore.width));
    // The rule between the two is on the side the panes are.
    expect(await panel(page).evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.borderLeftWidth, s.borderRightWidth];
    })).toEqual(['0px', '1px']);

    await page.reload();
    await pane(page).waitFor();
    await page.keyboard.press('Control+Shift+B');
    await expect(panel(page)).toHaveAttribute('data-dashboard-panel', 'left');
  });

  test('a tap, a short drag and Close do not move it', async ({ page }) => {
    await open(page);
    const h = await box(handle(page));
    const at = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    await page.mouse.click(at.x, at.y);
    await drag(page, at, at.x - 60);
    await expect(panel(page)).toHaveAttribute('data-dashboard-panel', 'right');
    const close = panel(page).getByRole('button', { name: 'Close' });
    const c = await box(close);
    await drag(page, { x: c.x + 5, y: c.y + 5 }, 60);
    await expect(panel(page)).toHaveAttribute('data-dashboard-panel', 'right');
    await close.click();
    await expect(panel(page)).toHaveCount(0);
  });

  test('closed while held, it opens in its place and can be moved again', async ({ page }) => {
    await open(page);
    const at = await box(panel(page));
    const title = await box(panel(page).getByRole('heading', { name: 'Dashboard' }));
    await page.mouse.move(title.x + 20, title.y + 5);
    await page.mouse.down();
    await page.mouse.move(title.x - 100, title.y + 5, { steps: 4 });
    await page.keyboard.press('Control+Shift+B');
    await expect(panel(page)).toHaveCount(0);
    await page.mouse.up();
    await page.keyboard.press('Control+Shift+B');
    await expect.poll(() => box(panel(page))).toEqual(at);
    await drag(page, { x: title.x + 20, y: title.y + 5 }, 60);
    await expect(panel(page)).toHaveAttribute('data-dashboard-panel', 'left');
  });

  test('the handle moves it from a hardware keyboard, and says where to', async ({ page }) => {
    await open(page);
    await panel(page).getByRole('button', { name: 'Move the dashboard to the left' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => side(page)).toBe('left');
    await expect(panel(page).getByRole('button', { name: 'Move the dashboard to the right' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => side(page)).toBe('right');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => side(page)).toBe('left');
  });

  test("the panes' keyboard sits over it on either side", async ({ page }) => {
    await open(page, {
      'hrdle-dashboard-side': 'left',
      'hrdle-floating-keyboard-visible': 'true',
      'hrdle-tablet-keyboard-spot': 'bottom-left',
    });
    const keyboard = page.locator('[data-docked-keyboard]');
    await expect.poll(async () => (await box(keyboard)).x).toBe(0);
    expect(overlaps(await box(keyboard), await box(panel(page)))).toBe(true);
    // Drawn over it, not under.
    const k = await box(keyboard);
    expect(
      await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-docked-keyboard]'), [k.x + 60, k.y + k.height / 2]),
    ).toBe(true);

    // Its places are read across the dashboard and the panes together.
    const h = await box(page.locator('[data-keyboard-handle]'));
    await drag(page, { x: h.x + h.width / 2, y: h.y + h.height / 2 }, (page.viewportSize()?.width ?? 0) - 40);
    await expect(keyboard).toHaveAttribute('data-docked-keyboard', 'bottom-right');
    const r = await box(keyboard);
    expect(Math.round(r.x + r.width)).toBe(page.viewportSize()?.width);

    await handle(page).focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => overlaps(await box(keyboard), await box(panel(page)))).toBe(true);
    const after = await box(keyboard);
    expect(Math.round(after.x + after.width)).toBe(page.viewportSize()?.width);
  });

  test("a chat keeps clear of a keyboard that stays put as the dashboard changes sides", async ({ page }) => {
    test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
    await open(page, { 'hrdle-tablet-keyboard-spot': 'bottom-right' });
    await openChatView(page);
    const field = page.getByTestId('chat-composer').locator('textarea');
    await field.click();
    const keyboard = page.locator('[data-docked-keyboard]');
    await expect(keyboard).toBeVisible();
    for (const to of ['left', 'right'] as const) {
      const title = await box(panel(page).getByRole('heading', { name: 'Dashboard' }));
      await drag(page, { x: title.x + 20, y: title.y + 5 }, to === 'left' ? 60 : (page.viewportSize()?.width ?? 0) - 60);
      await expect(panel(page)).toHaveAttribute('data-dashboard-panel', to);
      await expect(field).toBeFocused();
      await expect.poll(async () => overlaps(await box(field), await box(keyboard))).toBe(false);
    }
  });

  test('with files open beside the panes, all three stay and the files hold their own keyboard', async ({ page }) => {
    test.skip(test.info().project.name === 'responsive-pc', 'touch screens only');
    await page.setViewportSize({ width: 1180, height: 820 });
    await open(page, { 'hrdle-tablet-keyboard-spot': 'bottom-right' });
    await page.route('**/api/files/**', async (route) => {
      const endpoint = new URL(route.request().url()).pathname.split('/').pop();
      const file = { name: 'a.txt', path: '/home/dev/project/a.txt', type: 'file', size: 1, modifiedAt: '2026-01-01T00:00:00.000Z', isHidden: false, extension: 'txt' };
      await route.fulfill({
        json: endpoint === 'list' ? { path: '/home/dev/project', parentPath: '/home/dev', files: [file] } : endpoint === 'changes' ? { changes: [] } : {},
      });
    });
    await page.getByTestId('action-files').click();
    const files = page.locator('[data-file-viewer="docked"]');
    await page.getByPlaceholder('Filter').tap();
    const keyboard = page.locator('[data-field-keyboard] [data-docked-keyboard]');
    await expect(keyboard).toBeVisible();
    for (const to of ['left', 'right'] as const) {
      const title = await box(panel(page).getByRole('heading', { name: 'Dashboard' }));
      await drag(page, { x: title.x + 20, y: title.y + 5 }, to === 'left' ? 60 : 1120);
      await expect(panel(page)).toHaveAttribute('data-dashboard-panel', to);
      await expect.poll(async () => {
        const [f, k] = [await box(files), await box(keyboard)];
        return k.x >= f.x - 1 && k.x + k.width <= f.x + f.width + 1;
      }).toBe(true);
      const [f, d, p] = [await box(files), await box(panel(page)), await box(pane(page))];
      expect(overlaps(f, d) || overlaps(f, p) || overlaps(d, p)).toBe(false);
      expect(p.width).toBeGreaterThanOrEqual(319);
      expect(p.x).toBeLessThan(f.x);
    }
  });
});
