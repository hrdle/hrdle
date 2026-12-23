import { expect, type Locator, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * The workspace list's header: what holds on every tab on one line, the list's
 * own view switch and search on another - and the two lines joined into one
 * wherever the header is wide enough to carry both.
 */

async function clickListOpener(page: Page): Promise<void> {
  await page.locator('[data-onboarding="session-list"]').first().click();
}

async function openList(page: Page): Promise<void> {
  await bootApp(page);
  await clickListOpener(page);
  await expect(
    page.getByRole('button', { name: 'セッション', exact: true }),
  ).toBeVisible();
}

async function middle(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('not on screen');
  return box.y + box.height / 2;
}

const isPhone = () => test.info().project.name === 'responsive-mobile';
const viewSwitch = (page: Page) => page.getByRole('button', { name: /^(リスト|ボード)(に切り替える)?$/ });

test.describe('workspace list header', () => {
  test('the view switch sits on the tabs\' line, and a phone keeps its search behind a button', async ({
    page,
  }) => {
    await openList(page);
    const tabs = page.getByRole('button', { name: 'セッション', exact: true });
    const create = page.locator('[data-onboarding="new-session"]');

    const tabsY = await middle(tabs);
    // Creating a session means the same on every tab, so it stays on the
    // tabs' line at every width.
    expect(Math.abs((await middle(create)) - tabsY)).toBeLessThan(4);
    expect(Math.abs((await middle(viewSwitch(page).first())) - tabsY)).toBeLessThan(4);

    if (isPhone()) await expect(page.getByPlaceholder('セッション…')).toHaveCount(0);
    else await expect(page.getByPlaceholder('セッション…')).toBeVisible();
  });

  test('the history tab carries no workspace search or view switch', async ({
    page,
  }) => {
    await openList(page);
    await page.getByRole('button', { name: '履歴', exact: true }).click();

    // A workspace search here filtered a list that is not on screen.
    await expect(page.getByPlaceholder('セッション…')).toHaveCount(0);
    await expect(viewSwitch(page)).toHaveCount(0);
  });

  test('choosing a view is remembered', async ({ page }) => {
    await openList(page);
    // A phone's one button names the view a press gives; the wide header's
    // segment says which is on.
    const onBoard = () =>
      isPhone()
        ? expect(page.getByRole('button', { name: 'リストに切り替える', exact: true })).toBeVisible()
        : expect(page.getByRole('button', { name: 'ボード', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /^ボード(に切り替える)?$/ }).click();
    await onBoard();

    await page.reload();
    await page.locator('#root > *').first().waitFor({ state: 'attached' });
    await clickListOpener(page);
    await onBoard();
  });
});

test.describe("a phone's list header", () => {
  test.skip(() => !isPhone(), 'the one-line header is the phone\'s');

  const header = (page: Page) => page.locator('[data-list-header]');

  for (const width of [360, 412, 320]) {
    test(`at ${width}px it is one line of buttons a finger can hit, none cut off`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await openList(page);
      for (const tab of ['セッション', '履歴']) {
        await page.getByRole('button', { name: tab, exact: true }).click();
        const measured = await header(page).evaluate((el) => {
          const row = el.firstElementChild as HTMLElement;
          const boxes = [...row.querySelectorAll('button')]
            .map((b) => b.getBoundingClientRect())
            .filter((b) => b.width > 0);
          return {
            height: el.getBoundingClientRect().height,
            overflow: row.scrollWidth - row.clientWidth,
            right: Math.max(...boxes.map((b) => b.right)),
            narrowest: Math.min(...boxes.map((b) => b.width)),
            lines: new Set(boxes.map((b) => Math.round(b.top + b.height / 2))).size,
          };
        });
        expect(measured.lines, `${tab}: one line`).toBe(1);
        expect(measured.height).toBeLessThan(60);
        expect(measured.overflow).toBeLessThanOrEqual(0);
        expect(measured.right).toBeLessThanOrEqual(width);
        expect(measured.narrowest).toBeGreaterThanOrEqual(44);
      }
    });
  }

  test('the dashboard and Settings are in its menu', async ({ page }) => {
    await openList(page);
    await page.getByRole('button', { name: 'そのほか', exact: true }).click();
    await expect(page.getByRole('button', { name: 'ダッシュボード', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await expect(page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '設定' }) })).toBeVisible();
  });

  test('too narrow for every button, the view switch is in the menu instead', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await openList(page);
    await expect(page.getByRole('button', { name: 'ボードに切り替える', exact: true })).toBeHidden();
    await page.getByRole('button', { name: 'そのほか', exact: true }).click();
    await page.getByRole('button', { name: 'ボード', exact: true }).click();
    await page.getByRole('button', { name: 'そのほか', exact: true }).click();
    await expect(page.getByRole('button', { name: 'ボード', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the search opens over the line, and leaving it empties it', async ({ page }) => {
    await openList(page);
    const before = await header(page).evaluate((el) => el.getBoundingClientRect().height);
    await page.getByRole('button', { name: '検索', exact: true }).click();
    const search = page.getByPlaceholder('セッション…');
    await expect(search).toBeVisible();
    await expect(page.getByRole('button', { name: '履歴', exact: true })).toHaveCount(0);
    expect(await header(page).evaluate((el) => el.getBoundingClientRect().height)).toBe(before);

    await search.fill('notes');
    await page.getByRole('button', { name: '検索をやめる', exact: true }).click();
    await expect(search).toHaveCount(0);
    await expect(page.getByRole('button', { name: '履歴', exact: true })).toBeVisible();
    // Nothing is left filtering a list whose search is out of sight.
    await page.getByRole('button', { name: '検索', exact: true }).click();
    await expect(search).toHaveValue('');
  });

  test('clearing the search keeps the field, and Escape leaves it', async ({ page }) => {
    await openList(page);
    await page.getByRole('button', { name: '検索', exact: true }).click();
    const search = page.getByPlaceholder('セッション…');
    await search.fill('notes');
    const clear = page.getByRole('button', { name: 'クリア', exact: true });
    if (test.info().project.use.hasTouch) await clear.tap();
    else await clear.click();
    await expect(search).toHaveValue('');
    // Cleared to be typed again: the focus, and the keyboard with it, stay.
    await expect(search).toBeFocused();
    await search.fill('notes');
    // Escape while a word is being converted cancels the conversion, not the search.
    await search.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true })));
    await expect(search).toHaveValue('notes');
    await page.keyboard.press('Escape');
    await expect(search).toHaveCount(0);
    await expect(page.locator('[data-onboarding="new-session"]').filter({ visible: true })).toHaveCount(1);
  });

  test("the device's back leaves the search before it leaves the list", async ({ page }) => {
    await openList(page);
    await page.getByRole('button', { name: '検索', exact: true }).click();
    const search = page.getByPlaceholder('セッション…');
    await search.fill('notes');
    await page.goBack();
    await expect(search).toHaveCount(0);
    await expect(page.getByRole('button', { name: '履歴', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '検索', exact: true }).click();
    await expect(search).toHaveValue('');
  });

  // Fonts differ between devices: the line is measured with letters 5% wider
  // than this browser's, and must have room to spare with its own.
  for (const [lang, width, scale] of [['en', 320, '1.3'], ['en', 360, '1'], ['ja', 360, '1'], ['en', 320, '1'], ['ja', 393, '1.15']] as const)
    test(`${lang} at ${width}px and ${scale}: neither tab is cut short, with letters 5% wider too`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.addInitScript(([l, s]) => {
        localStorage.setItem('hrdle-language', l);
        localStorage.setItem('hrdle-ui-scale', s);
      }, [lang, scale]);
      await bootApp(page);
      await clickListOpener(page);
      await expect(header(page)).toBeVisible();
      const measure = () =>
        header(page).evaluate((el) => {
          const row = el.firstElementChild as HTMLElement;
          const tabs = el.querySelector('fieldset') as HTMLElement;
          return {
            room: (el.querySelector('[data-list-header-room]') as HTMLElement).getBoundingClientRect().width,
            cut: Math.max(row.scrollWidth - row.clientWidth, tabs.scrollWidth - tabs.clientWidth),
          };
        });
      const own = await measure();
      expect(own.cut).toBeLessThanOrEqual(0);
      expect(own.room).toBeGreaterThanOrEqual(10);
      await page.addStyleTag({ content: '[data-list-header] { letter-spacing: 0.05em; }' });
      const wider = await measure();
      expect(wider.cut).toBeLessThanOrEqual(0);
      expect(wider.room).toBeGreaterThan(0);
    });

  test('too narrow for the search button, the search is in the menu', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.addInitScript(() => localStorage.setItem('hrdle-ui-scale', '1.3'));
    await openList(page);
    await expect(page.getByRole('button', { name: '検索', exact: true })).toBeHidden();
    await page.getByRole('button', { name: 'そのほか', exact: true }).click();
    await page.getByRole('button', { name: '検索', exact: true }).click();
    await expect(page.getByPlaceholder('セッション…')).toBeFocused();
  });

  test('the history tab has its filters where the view switch was', async ({ page }) => {
    await openList(page);
    const at = (await viewSwitch(page).boundingBox())?.x;
    await page.getByRole('button', { name: '履歴', exact: true }).click();
    const filters = page.getByRole('button', { name: 'フィルタ', exact: true });
    await expect(filters).toBeVisible();
    expect((await filters.boundingBox())?.x).toBe(at);
    await page.getByRole('button', { name: '検索', exact: true }).click();
    await expect(page.getByPlaceholder('履歴を検索…')).toBeVisible();
  });
});
