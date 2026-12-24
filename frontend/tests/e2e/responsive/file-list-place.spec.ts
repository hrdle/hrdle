import { expect, type Page, test } from '@playwright/test';
import { actionTestId } from '../../../src/actions/sessionActions';
import { bootApp } from './fixtures';

/**
 * The file list keeps its place and marks the file that is open. Loading a
 * file must not unmount the list, which would put it back at its top.
 */

const DIR = '/home/dev/project';
const nameOf = (i: number) => `file-${String(i).padStart(2, '0')}.txt`;

async function openFiles(page: Page): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { withAgentPane: true });
  // Registered after bootApp's catch-all, so it is matched first.
  await page.route('**/api/files/**', async (route) => {
    const url = new URL(route.request().url());
    const endpoint = url.pathname.split('/').pop();
    let body: unknown = {};
    if (endpoint === 'list') {
      body = {
        path: DIR,
        parentPath: '/home/dev',
        files: Array.from({ length: 60 }, (_, i) => ({
          name: nameOf(i),
          path: `${DIR}/${nameOf(i)}`,
          type: 'file',
          size: 4,
          modifiedAt: '2026-01-01T00:00:00.000Z',
          isHidden: false,
          extension: 'txt',
        })),
      };
    } else if (endpoint === 'read') {
      const path = url.searchParams.get('path');
      body = { file: { path, content: `inside ${path}`, encoding: 'utf-8', mimeType: 'text/plain', size: 4, truncated: false, hash: 'h0' } };
    } else if (endpoint === 'changes') {
      body = { changes: [] };
    } else if (endpoint === 'git-changes') {
      body = { changes: [], branch: 'main' };
    } else if (endpoint === 'browse') {
      body = { path: '/home/dev', entries: [] };
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
  });
  const files = page.getByTestId(actionTestId('files')).first();
  const menu = page.getByTestId(actionTestId('block-menu')).first();
  await files.or(menu).first().waitFor();
  if (!(await files.isVisible())) await menu.click();
  await files.click();
  await expect(row(page, 0)).toBeVisible();
}

const row = (page: Page, i: number) => page.locator(`[data-path="${DIR}/${nameOf(i)}"]`);

/** How far the list the rows are in is scrolled. */
const scrolled = (page: Page) =>
  row(page, 0).evaluate((el) => {
    let box = el.parentElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    return box?.scrollTop ?? -1;
  });

async function pickTwo(page: Page, leaveFile: () => Promise<unknown>): Promise<void> {
  await openFiles(page);
  await row(page, 40).scrollIntoViewIfNeeded();
  const before = await scrolled(page);
  expect(before).toBeGreaterThan(0);

  for (const i of [40, 39]) {
    await row(page, i).click();
    await expect(page.getByText(`inside ${DIR}/${nameOf(i)}`)).toBeVisible();
    await leaveFile();
    await expect(row(page, i)).toBeInViewport();
    await expect(page.locator('[data-path][data-selected]')).toHaveCount(1);
    await expect(row(page, i)).toHaveAttribute('data-selected', 'true');
    expect(await scrolled(page)).toBe(before);
  }
}

test('the list is where it was left when a file is closed, with that file marked', async ({ page }) => {
  await pickTwo(page, async () => {
    await expect(row(page, 0)).toBeHidden();
    await page.goBack();
  });
});

test('the list beside the file keeps its place, and marks the file', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-mobile', 'side by side is a phone turned on its side');
  await page.setViewportSize({ width: 851, height: 393 });
  await pickTwo(page, () => expect(row(page, 39)).toBeVisible());
});
