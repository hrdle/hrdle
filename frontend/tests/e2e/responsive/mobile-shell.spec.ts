import { expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * What the phone's shell does, written down before it is rebuilt.
 *
 * `App.tsx` renders mobile from a component tree of its own while the tablet
 * uses `DesktopLayout`, and #7 merges the two. The merge is the kind
 * that looks finished long before it is: the trees agree on what the controls
 * *are* (that is `SESSION_ACTIONS` now) and disagree on where everything sits -
 * a session list is a page here and a modal there, the dashboard is a screen here and a panel there.
 *
 * None of that was asserted anywhere. These are characterisation tests: they
 * pass today, and their job is to keep passing while the tree underneath them
 * is replaced. A red one during the merge is the phone losing something.
 */
test.describe('mobile shell', () => {
  test.skip(
    () => test.info().project.name !== 'responsive-mobile',
    'describes the phone layout only',
  );

  test('where it is sits at the top, full width, and typing at the bottom', async ({
    page,
  }) => {
    await bootApp(page);

    const back = page.getByRole('button', { name: 'セッション一覧へ戻る' });
    const header = back.locator('xpath=..');
    const box = await header.boundingBox();
    const viewport = page.viewportSize();
    if (!box || !viewport) throw new Error('no header on screen');
    // Back, the session and its state at the top; what to do with it is left
    // to the thumb at the bottom.
    expect(Math.round(box.y)).toBe(0);
    expect(Math.round(box.x)).toBe(0);
    expect(Math.round(box.width)).toBe(viewport.width);

    const keyboard = await page.getByRole('button', { name: 'キーボードを表示' }).boundingBox();
    if (!keyboard) throw new Error('no way to the keyboard on screen');
    expect(Math.round(keyboard.y + keyboard.height)).toBe(viewport.height);
  });

  test('the terminal has everything between the header and the keyboard key', async ({ page }) => {
    await bootApp(page);

    const header = await page.getByRole('button', { name: 'セッション一覧へ戻る' }).locator('xpath=..').boundingBox();
    const keyboard = await page.getByRole('button', { name: 'キーボードを表示' }).boundingBox();
    const viewport = page.viewportSize();
    if (!header || !keyboard || !viewport) throw new Error('not on screen');

    // Rows are what the smallest screen there is runs short of: the header is
    // one line and nothing else sits between it and the keyboard's key.
    expect(header.height).toBeLessThanOrEqual(56);
    expect(keyboard.y - (header.y + header.height)).toBeGreaterThan(viewport.height * 0.8);
  });

  test('the session list is a screen, not a modal over the terminal', async ({
    page,
  }) => {
    await bootApp(page);
    await page.locator('[data-onboarding="session-list"]').click();

    // Its tabs are what identify the list itself rather than a session name
    // that happens to be on screen either way.
    const list = page.getByRole('button', { name: 'セッション', exact: true });
    await expect(list).toBeVisible();

    // The list's own header rather than one tab's label width: a merged
    // layout that swapped the screen for the tablet's modal would fail here
    // rather than on someone's phone.
    const box = await list
      .locator('xpath=ancestor::div[contains(@class,"@container")][1]')
      .boundingBox();
    const viewport = page.viewportSize();
    if (!box || !viewport) throw new Error('no session list on screen');
    expect(box.width).toBeGreaterThan(viewport.width * 0.9);
  });

  test('the dashboard is a screen too', async ({ page }) => {
    // No blocks known: the menu still opens, since it is the only way here.
    await bootApp(page);
    await page.getByTestId('action-block-menu').click();
    await expect(page.getByTestId('action-reload')).toBeVisible();
    await expect(page.getByTestId('action-files')).toBeVisible();
    await page.getByTestId('action-dashboard').click();

    // The tablet opens this as a side panel beside the terminal; the phone
    // gives it the screen, because half of 393px is not a dashboard.
    await expect(
      page.getByRole('heading', { name: '使用量', exact: true }),
    ).toBeVisible();
  });
});
