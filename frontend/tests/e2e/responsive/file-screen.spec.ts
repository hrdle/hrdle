import { expect, type Locator, type Page, test } from '@playwright/test';
import { actionTestId } from '../../../src/actions/sessionActions';
import { bootApp } from './fixtures';

/**
 * The open file's screen: its header, the ways to show it (Preview / Source /
 * Edit / Diff), the agent's mark on it, and Open with.
 *
 * Run on every responsive project, which covers the three places it is drawn:
 * beside the panes (PC, tablet) and over the whole screen (phone).
 */

const DIR = '/home/dev/project';
const PATH = `${DIR}/README.md`;
const ON_DISK = '# Title\n\nold line\n';
const SVG_PATH = `${DIR}/logo.svg`;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>';

const CLIP_PATH = `${DIR}/clip.mp4`;

async function stubFiles(page: Page): Promise<void> {
  // Registered after bootApp's catch-all, so these are matched first.
  await page.route('**/api/files/**', async (route) => {
    const url = new URL(route.request().url());
    const endpoint = url.pathname.split('/').pop();
    let body: unknown = {};
    if (endpoint === 'list') {
      body = {
        path: DIR,
        parentPath: '/home/dev',
        files: [
          {
            name: 'README.md',
            path: PATH,
            type: 'file',
            size: ON_DISK.length,
            modifiedAt: '2026-01-01T00:00:00.000Z',
            isHidden: false,
            extension: 'md',
          },
          {
            name: 'logo.svg',
            path: SVG_PATH,
            type: 'file',
            size: SVG.length,
            modifiedAt: '2026-01-01T00:00:00.000Z',
            isHidden: false,
            extension: 'svg',
          },
          {
            name: 'clip.mp4',
            path: CLIP_PATH,
            type: 'file',
            size: 4096,
            modifiedAt: '2026-01-01T00:00:00.000Z',
            isHidden: false,
            extension: 'mp4',
          },
        ],
      };
    } else if (endpoint === 'raw') {
      await route.fulfill({ contentType: 'image/svg+xml', body: SVG }).catch(() => {});
      return;
    } else if (endpoint === 'read' && url.searchParams.get('path') === SVG_PATH) {
      body = {
        file: {
          path: SVG_PATH,
          content: '',
          encoding: 'utf-8',
          mimeType: 'image/svg+xml',
          size: SVG.length,
          truncated: false,
        },
      };
    } else if (endpoint === 'read' && url.searchParams.get('path') === CLIP_PATH) {
      body = {
        file: { path: CLIP_PATH, content: '', encoding: 'utf-8', mimeType: 'video/mp4', size: 4096, truncated: false },
      };
    } else if (endpoint === 'read') {
      body = {
        file: {
          path: PATH,
          content: ON_DISK,
          encoding: 'utf-8',
          mimeType: 'text/markdown',
          size: ON_DISK.length,
          truncated: false,
          hash: 'h0',
        },
      };
    } else if (endpoint === 'changes') {
      body = {
        changes: [
          {
            path: PATH,
            toolName: 'Edit',
            timestamp: new Date(Date.now() - 2 * 60_000).toISOString(),
            oldContent: 'old line',
            newContent: 'new line\nanother line',
          },
          {
            path: SVG_PATH,
            toolName: 'Write',
            timestamp: new Date(Date.now() - 60_000).toISOString(),
            oldContent: '',
            newContent: SVG,
          },
        ],
      };
    } else if (endpoint === 'git-changes') {
      body = { changes: [], branch: 'main' };
    } else if (endpoint === 'browse') {
      body = { path: '/home/dev', entries: [] };
    }
    await route
      .fulfill({ contentType: 'application/json', body: JSON.stringify(body) })
      .catch(() => {});
  });
}

/** A tap on the touch projects, a click with the mouse on the PC one. */
async function press(target: Locator): Promise<void> {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.click();
}

/** `withMain`: this server has its main switched on. */
async function openReadme(page: Page, withMain = false, name = 'README.md') {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  // An agent pane, whose conversation is what the changes are read from.
  await bootApp(page, { withAgentPane: true });
  await stubFiles(page);
  if (withMain) {
    // After bootApp's catch-all, so it is matched first, and read again: the
    // setting is read once a page.
    await page.route('**/api/main', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ available: true, enabled: true, workspaceId: 'main-1', folder: '/home/dev/main' }),
      }),
    );
    await page.reload();
    await page.locator('#root > *').first().waitFor({ state: 'attached' });
  }
  // A phone keeps Files in the block menu; the tablet's header (768px and
  // wider, a phone's project included) has it out.
  const files = page.getByTestId(actionTestId('files')).first();
  await files.or(page.getByTestId(actionTestId('block-menu')).first()).first().waitFor();
  if (!(await files.isVisible())) await press(page.getByTestId(actionTestId('block-menu')).first());
  await press(files);
  await press(page.getByText(name, { exact: true }).first());
  const modes = page.getByRole('group', { name: 'Show as', exact: true });
  await expect(modes).toBeVisible();
  return modes;
}

/** Beside the list on a wide screen; on a phone the list is behind the open file. */
async function openAnother(page: Page, name: string): Promise<void> {
  const row = page.getByText(name, { exact: true }).first();
  if (!(await row.isVisible())) await page.keyboard.press('Escape');
  await press(row);
}

test('a file offers the ways it can be shown, the agent change among them', async ({ page }) => {
  const modes = await openReadme(page);
  await expect(modes.getByRole('button')).toHaveText(['Preview', 'Source', 'Edit', 'Diff +2 −1']);
  await expect(modes.getByRole('button', { name: 'Source' })).toHaveAttribute('aria-pressed', 'true');

  const strip = page.getByTestId('agent-change-strip');
  await expect(strip).toContainText('Edited by the agent');
  await press(strip.getByRole('button', { name: 'Diff' }));
  await expect(modes.getByRole('button', { name: 'Diff +2 −1' })).toHaveAttribute('aria-pressed', 'true');
  // On screen already, so the strip no longer offers it.
  await expect(strip.getByRole('button')).toHaveCount(0);
  await expect(page.getByText('another line')).toBeVisible();
});

test('leaving Edit with unsaved text asks first', async ({ page }) => {
  const modes = await openReadme(page);
  await press(modes.getByRole('button', { name: 'Edit' }));
  const text = page.getByTestId('file-editor').locator('textarea');
  await expect(text).toHaveValue(ON_DISK);
  await press(text);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('typed');

  await press(modes.getByRole('button', { name: 'Source' }));
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('Discard');
  await press(ask.getByRole('button', { name: 'Keep editing' }));
  await expect(text).toHaveValue(`${ON_DISK}typed`);
  await expect(modes.getByRole('button', { name: 'Edit' })).toHaveAttribute('aria-pressed', 'true');

  await press(modes.getByRole('button', { name: 'Source' }));
  await press(page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }));
  await expect(page.getByTestId('file-editor')).toHaveCount(0);
  await expect(modes.getByRole('button', { name: 'Source' })).toHaveAttribute('aria-pressed', 'true');
});

test("the system's back gesture asks before it leaves unsaved text", async ({ page }) => {
  const modes = await openReadme(page);
  await press(modes.getByRole('button', { name: 'Edit' }));
  const text = page.getByTestId('file-editor').locator('textarea');
  await press(text);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('typed');
  // Escape belongs to the text (an IME cancels with it): nothing is left.
  await page.keyboard.press('Escape');
  await expect(text).toHaveValue(`${ON_DISK}typed`);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);

  await page.evaluate(() => history.back());
  const ask = page.getByRole('alertdialog');
  await press(ask.getByRole('button', { name: 'Keep editing' }));
  await expect(text).toHaveValue(`${ON_DISK}typed`);

  // Kept, so the gesture still has a step to take.
  await page.evaluate(() => history.back());
  await press(page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }));
  await expect(page.getByTestId('file-editor')).toHaveCount(0);
  await expect(page.getByTestId('file-header')).toHaveCount(0);
  await expect(page.getByText('logo.svg', { exact: true })).toBeVisible();
});

test.describe('a phone on its side, the list beside the file', () => {
  test.use({ viewport: { width: 851, height: 393 } });

  test('a change row picked beside unsaved text keeps the editor', async ({ page }) => {
    test.skip(test.info().project.name !== 'responsive-mobile', 'two panes are a phone on its side');
    const modes = await openReadme(page);
    await press(page.getByRole('group', { name: 'File Browser' }).getByRole('button', { name: /^Changes/ }));
    await press(page.getByRole('button', { name: /^Claude/ }));
    await press(modes.getByRole('button', { name: 'Edit' }));
    const text = page.getByTestId('file-editor').locator('textarea');
    await press(text);
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('typed');
    // The bars give their height to the text while editing.
    const top = await modes.boundingBox();
    const keys = await page.getByTestId('file-editor').getByRole('button').first().boundingBox();
    expect((keys?.y ?? 0) - ((top?.y ?? 0) + (top?.height ?? 0))).toBeGreaterThan(120);

    await press(page.getByText('logo.svg', { exact: true }).first());
    await expect(page.getByText('Save or close the file you are editing first')).toBeVisible();
    await expect(text).toHaveValue(`${ON_DISK}typed`);
  });

  test('a folder picked beside unsaved text moves the list and keeps the editor', async ({ page }) => {
    test.skip(test.info().project.name !== 'responsive-mobile', 'two panes are a phone on its side');
    const modes = await openReadme(page);
    await press(modes.getByRole('button', { name: 'Edit' }));
    const text = page.getByTestId('file-editor').locator('textarea');
    await press(text);
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('typed');
    await press(page.getByRole('button', { name: 'Home', exact: true }));
    await expect(page.getByTestId('file-header')).toBeVisible();
    await expect(text).toHaveValue(`${ON_DISK}typed`);
  });
});

test("a phone's list has where it is at the top and what to do at the bottom", async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-mobile', 'the phone layout');
  await openReadme(page);
  await press(page.getByTestId('file-header').getByRole('button', { name: 'Back' }));
  const back = await page.getByRole('button', { name: 'Back to the session' }).boundingBox();
  const list = await page.getByRole('group', { name: 'File Browser' }).boundingBox();
  const height = page.viewportSize()?.height ?? 0;
  expect(back?.y ?? height).toBeLessThan(60);
  expect(list?.y ?? 0).toBeGreaterThan(height - 120);
  await press(page.getByRole('button', { name: 'Back to the session' }));
  await expect(page.getByTestId('file-list-bar')).toBeHidden();
});

test('the file being edited is not renamed from under unsaved text', async ({ page }) => {
  const modes = await openReadme(page);
  await press(modes.getByRole('button', { name: 'Edit' }));
  const text = page.getByTestId('file-editor').locator('textarea');
  await press(text);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('typed');
  await press(page.getByTestId('file-header').getByRole('button', { name: 'More actions' }));
  await press(page.getByRole('button', { name: 'Rename or move' }));
  await page.locator('#file-rename').fill('NOTES.md');
  await press(page.getByRole('button', { name: 'Rename', exact: true }));
  await expect(page.getByText('Save or close the file you are editing first')).toBeVisible();
  await expect(text).toHaveValue(`${ON_DISK}typed`);
});

test('a picture the agent wrote is shown as itself or as the change', async ({ page }) => {
  const modes = await openReadme(page, false, 'logo.svg');
  await expect(modes.getByRole('button')).toHaveText(['Preview', /^Diff/]);
  await expect(modes.getByRole('button', { name: 'Preview' })).toHaveAttribute('aria-pressed', 'true');
  await press(modes.getByRole('button', { name: /^Diff/ }));
  await expect(modes.getByRole('button', { name: /^Diff/ })).toHaveAttribute('aria-pressed', 'true');
  await press(modes.getByRole('button', { name: 'Preview' }));
  await expect(modes.getByRole('button', { name: 'Preview' })).toHaveAttribute('aria-pressed', 'true');
});

test('Open with names the built-in viewer', async ({ page }) => {
  await openReadme(page);
  await press(page.getByTestId('open-with'));
  const menu = page.getByRole('menu', { name: 'Open with' });
  await expect(menu.getByRole('menuitemradio', { checked: true })).toContainText('Markdown');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  // Escape put the menu away and nothing else: the file is still open.
  await expect(page.getByTestId('file-header')).toBeVisible();
  // The main is off in this harness, so it is not offered.
  await press(page.getByTestId('open-with'));
  await expect(menu.getByRole('menuitem')).toHaveCount(0);
});

test('Open with asks the main for a viewer, in its composer', async ({ page }) => {
  await openReadme(page, true);
  await page.evaluate(() => {
    const w = window as unknown as { asked: unknown[] };
    w.asked = [];
    window.addEventListener('hrdle-main-chat-insert', (e: Event) => w.asked.push((e as CustomEvent).detail));
  });
  await press(page.getByTestId('open-with'));
  await press(page.getByRole('menuitem', { name: 'Ask Main for a viewer…' }));
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { asked: unknown[] }).asked))
    .toEqual([{ workspaceId: 'main-1', text: `Make a viewer for files like "${PATH}": ` }]);
});

test('the file screen is pressed with a finger', async ({ page }) => {
  const modes = await openReadme(page);
  const header = page.getByTestId('file-header');
  const targets = [
    ...(await header.getByRole('button').all()),
    page.getByRole('button', { name: 'Display settings' }),
  ];
  await press(modes.getByRole('button', { name: 'Edit' }));
  targets.push(page.getByTestId('file-editor').getByRole('button', { name: 'Save' }));
  for (const target of targets) {
    const box = await target.boundingBox();
    expect(box, await target.getAttribute('aria-label') ?? (await target.innerText())).not.toBeNull();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  }
});

test('a video opened after a picture plays from its own URL', async ({ page }) => {
  await openReadme(page, false, 'logo.svg');
  // Never answered: the element is looked at while its first bytes are on the way.
  await page.route('**/api/files/raw?*clip.mp4*', () => {});
  await openAnother(page, 'clip.mp4');
  await expect(page.locator('video')).toHaveAttribute('src', /^\/api\/files\/raw\?path=.*clip\.mp4/);
});

test('a video that cannot be played says so and can be tried again', async ({ page }) => {
  await openReadme(page);
  let down = false;
  await page.route('**/api/files/raw?*clip.mp4*', (route) =>
    down ? route.abort() : route.fulfill({ contentType: 'video/mp4', body: 'not a video' }),
  );
  await openAnother(page, 'clip.mp4');
  const notice = page.getByRole('alert').filter({ hasText: 'file' });
  await expect(notice).toContainText('could not be played here');
  await expect(notice.getByRole('button', { name: 'Download' })).toBeVisible();

  down = true;
  await press(notice.getByRole('button', { name: 'Try again', exact: true }));
  await expect(notice).toContainText('Could not load the file');
});
