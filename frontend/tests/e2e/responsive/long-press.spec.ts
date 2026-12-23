import { type CDPSession, expect, type Locator, type Page, test } from '@playwright/test';
import { actionTestId } from '../../../src/actions/sessionActions';
import { bootApp } from './fixtures';

/**
 * What a hold opens answers nothing until the finger lifts, wherever that is:
 * the session's menu, a pane's and a file's all open under it.
 */

test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

const at = new Date().toISOString();
const id = (kind: string, n: number) => `${kind}:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const block = (n: number, w: number) => ({ blockId: id('block', n), windowId: id('window', w), isActive: n % 100 === 0, currentCommand: 'zsh', indicatorState: 'idle' });
const session = (n: number, blocks: object[]) => ({
  id: id('session', n), name: `session ${n}`, createdAt: at, lastAccessedAt: at, state: 'idle', currentPath: '/home/dev/x',
  activeWindowId: id('window', n), blocks,
});
const DIR = '/home/dev/project';

const settled = (el: Locator) => el.evaluate((e) => Promise.all(e.getAnimations({ subtree: true }).map((a) => a.finished)));

/** Holds a finger at a point until `opened` shows, then for as long again as a slow lift takes. */
async function hold(page: Page, point: { x: number; y: number }, opened: Locator): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await expect(opened).toBeVisible();
  await settled(opened);
  await page.waitForTimeout(900);
  return cdp;
}

/** Lifts, and checks that nothing came of it. */
async function liftDoesNothing(page: Page, cdp: CDPSession, opened: Locator): Promise<void> {
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && !r.url().includes('/api/logs')) writes.push(`${r.method()} ${r.url()}`);
  });
  const before = await opened.innerHTML();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(600);
  await expect(opened).toBeVisible();
  expect((await opened.innerHTML()) === before, 'what opened is unchanged').toBe(true);
  await expect(page.locator('input:focus, textarea:focus')).toHaveCount(0);
  await expect(page.locator('[data-field-keyboard]')).toHaveCount(0);
  expect(writes).toEqual([]);
}

/** Where a part of what a right click opens is, for a hold to open it again
 *  with the finger there. Left of its middle: a tablet's list has two columns,
 *  and nothing to hold between them. */
async function placeOf(page: Page, opened: Locator, target: Locator) {
  await expect(opened).toBeVisible();
  await settled(opened);
  const box = await target.boundingBox();
  if (!box) throw new Error('not on screen');
  await page.keyboard.press('Escape');
  await expect(opened).toHaveCount(0);
  return { x: Math.round(box.x + box.width / 4), y: Math.round(box.y + box.height / 2) };
}

const dialog = (page: Page) => page.getByRole('dialog').last();

test.describe('the session list', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
    const many = Array.from({ length: 40 }, (_, i) => session(i + 2, [block((i + 2) * 100, i + 2)]));
    await bootApp(page, { sessions: [session(1, Array.from({ length: 30 }, (_, i) => block(100 + i, 1))), ...many] });
    await page.locator('[data-onboarding="session-list"]').first().click();
    await expect(page.getByText('session 2', { exact: true }).last()).toBeVisible();
  });

  for (const what of ['Session name', 'red', 'Delete Session']) {
    test(`a session's menu, lifted over ${what}`, async ({ page }) => {
      const menu = dialog(page);
      const target = what === 'Session name' ? menu.getByLabel(what) : menu.getByRole('button', { name: what });
      await page.getByText('session 3', { exact: true }).last().click({ button: 'right' });
      const point = await placeOf(page, menu, target);
      const cdp = await hold(page, point, menu);
      const box = await target.boundingBox();
      expect(box && point.y > box.y && point.y < box.y + box.height).toBe(true);
      await liftDoesNothing(page, cdp, menu);
      // The next tap is the person's own.
      await target.tap();
      if (what === 'Session name') await expect(target).toBeFocused();
      else if (what === 'Delete Session') await expect(page.getByRole('alertdialog')).toBeVisible();
      else await expect(menu).toHaveCount(0);
    });
  }

  test("a pane's menu", async ({ page }) => {
    await page.getByRole('button', { name: /session 1$|session 1 / }).and(page.locator('[aria-expanded]')).first().click();
    const row = page.getByRole('button', { name: 'Shell zsh' }).nth(12);
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const box = await row.boundingBox();
    if (!box) throw new Error('no row');
    const menu = dialog(page);
    const cdp = await hold(page, { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }, menu);
    await liftDoesNothing(page, cdp, menu);
  });
});

test("a file's actions", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { withAgentPane: true });
  await page.route('**/api/files/**', async (route) => {
    const list = new URL(route.request().url()).pathname.endsWith('/list');
    const files = Array.from({ length: 60 }, (_, i) => ({
      name: `f${i}.txt`, path: `${DIR}/f${i}.txt`, type: 'file', size: 4, modifiedAt: at, isHidden: false, extension: 'txt',
    }));
    await route.fulfill({ json: list ? { path: DIR, parentPath: '/home/dev', files } : { changes: [] } }).catch(() => {});
  });
  const files = page.getByTestId(actionTestId('files')).first();
  const more = page.getByTestId(actionTestId('block-menu')).first();
  await files.or(more).first().waitFor();
  if (!(await files.isVisible())) await more.click();
  await files.click();
  const box = await page.locator(`[data-path="${DIR}/f9.txt"]`).boundingBox();
  if (!box) throw new Error('no row');
  const actions = page.getByText('Copy path');
  const cdp = await hold(page, { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }, actions);
  await liftDoesNothing(page, cdp, actions);
});
