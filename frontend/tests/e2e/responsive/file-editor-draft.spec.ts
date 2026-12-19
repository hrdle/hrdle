import { expect, type Locator, type Page, test } from '@playwright/test';
import { actionTestId } from '../../../src/actions/sessionActions';
import { bootApp } from './fixtures';

/**
 * Unsaved text survives the viewer's two-pane breakpoint.
 *
 * The file viewer draws its editor in one place at 768px and wider and in
 * another below it, so crossing 768 (a tablet turned, a window narrowed)
 * mounts a new editor. An edit kept inside the editor was re-read from the
 * file there, and the typing was gone with nothing to show for it.
 *
 * Run on every responsive project, which is what covers both inputs: the PC
 * project clicks with a mouse, the tablet and phone projects tap.
 */

const DIR = '/home/dev/project';
const PATH = `${DIR}/notes.txt`;
const ON_DISK = 'first line\n';
const TYPED = 'typed before the resize';

async function stubFiles(page: Page): Promise<void> {
  // Registered after bootApp's catch-all, so these are matched first.
  await page.route('**/api/files/**', async (route) => {
    const url = new URL(route.request().url());
    const endpoint = url.pathname.split('/').pop();
    const body =
      endpoint === 'list'
        ? {
            path: DIR,
            parentPath: '/home/dev',
            files: [
              {
                name: 'notes.txt',
                path: PATH,
                type: 'file',
                size: ON_DISK.length,
                modifiedAt: '2026-01-01T00:00:00.000Z',
                isHidden: false,
                extension: 'txt',
              },
            ],
          }
        : endpoint === 'read'
          ? {
              file: {
                path: PATH,
                content: ON_DISK,
                encoding: 'utf-8',
                mimeType: 'text/plain',
                size: ON_DISK.length,
                truncated: false,
                hash: 'h0',
              },
            }
          : endpoint === 'changes'
            ? { changes: [] }
            : endpoint === 'browse'
              ? { path: '/home/dev', entries: [] }
              : {};
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

/** A tap on the touch projects, a click with the mouse on the PC one. */
async function press(target: Locator): Promise<void> {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.click();
}

async function setWidth(page: Page, width: number): Promise<void> {
  const height = page.viewportSize()?.height ?? 800;
  await page.setViewportSize({ width, height });
}

for (const [from, to] of [
  [768, 767],
  [767, 768],
] as const) {
  test(`unsaved text survives ${from} -> ${to} -> ${from}`, async ({ page }) => {
    // The labels below are matched in English; the machine's own locale
    // would otherwise pick the language.
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
    await bootApp(page);
    await stubFiles(page);
    await setWidth(page, from);

    await press(page.getByTestId(actionTestId('files')).first());
    await press(page.getByText('notes.txt', { exact: true }).first());
    await press(page.getByRole('button', { name: 'Edit', exact: true }));

    const editor = page.getByTestId('file-editor');
    const text = editor.locator('textarea');
    await expect(text).toHaveValue(ON_DISK);
    await press(text);
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(TYPED);
    const edited = ON_DISK + TYPED;
    await expect(text).toHaveValue(edited);
    await expect(editor.getByText('Unsaved')).toBeVisible();

    for (const width of [to, from]) {
      await setWidth(page, width);
      await expect(page.getByTestId('file-editor')).toHaveCount(1);
      await expect(text).toHaveValue(edited);
      await expect(editor.getByText('Unsaved')).toBeVisible();
    }
  });
}
