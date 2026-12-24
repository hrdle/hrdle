import { expect, type Locator, type Page, test } from '@playwright/test';
import { actionTestId } from '../../../src/actions/sessionActions';
import { bootApp } from './fixtures';

/**
 * The edit in the file viewer outlives the editor drawing it.
 *
 * The viewer draws its editor in one place at 768px and wider and in another
 * below it, so crossing 768 (a phone turned, a window narrowed) mounts a new
 * editor, which has to pick up the text, its save state and any conflict.
 *
 * Run on every responsive project, which is what covers both inputs: the PC
 * project clicks with a mouse, the tablet and phone projects tap.
 */

const DIR = '/home/dev/project';
const PATH = `${DIR}/notes.txt`;
const ON_DISK = 'first line\n';
const TYPED = 'typed before the resize';

/** The file on the server: reads answer what is there, writes check the hash. */
interface Disk {
  content: string;
  hash: string;
  reads: number;
  writes: number;
  /** Held reads and writes wait for this before they are answered. */
  holdReads: Promise<void> | null;
  holdWrites: Promise<void> | null;
  /** Writes answer 500 and change nothing. */
  failWrites: boolean;
}

function newDisk(): Disk {
  return { content: ON_DISK, hash: 'h0', reads: 0, writes: 0, holdReads: null, holdWrites: null, failWrites: false };
}

async function stubFiles(page: Page, disk: Disk): Promise<void> {
  // Registered after bootApp's catch-all, so these are matched first.
  await page.route('**/api/files/**', async (route) => {
    const url = new URL(route.request().url());
    const endpoint = url.pathname.split('/').pop();
    let status = 200;
    let body: unknown = {};
    if (endpoint === 'list') {
      body = {
        path: DIR,
        parentPath: '/home/dev',
        files: [
          {
            name: 'notes.txt',
            path: PATH,
            type: 'file',
            size: disk.content.length,
            modifiedAt: '2026-01-01T00:00:00.000Z',
            isHidden: false,
            extension: 'txt',
          },
        ],
      };
    } else if (endpoint === 'read') {
      disk.reads++;
      // Answered with the disk as it was when the request arrived.
      body = {
        file: {
          path: PATH,
          content: disk.content,
          encoding: 'utf-8',
          mimeType: 'text/plain',
          size: disk.content.length,
          truncated: false,
          hash: disk.hash,
        },
      };
      if (disk.holdReads) await disk.holdReads;
    } else if (endpoint === 'write') {
      disk.writes++;
      const req = route.request().postDataJSON() as { content: string; expectedHash: string | null };
      if (disk.failWrites) {
        status = 500;
        body = { error: 'disk full' };
      } else if (req.expectedHash !== disk.hash) {
        status = 409;
        body = { currentHash: disk.hash };
      } else {
        disk.content = req.content;
        disk.hash = `h${disk.writes}`;
        body = { hash: disk.hash };
      }
      if (disk.holdWrites) await disk.holdWrites;
    } else if (endpoint === 'changes') {
      body = { changes: [] };
    } else if (endpoint === 'browse') {
      body = { path: '/home/dev', entries: [] };
    }
    await route
      .fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
      .catch(() => {});
  });
}

function hold(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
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

async function openEditor(page: Page, disk: Disk, width: number) {
  // The labels below are matched in English; the machine's own locale
  // would otherwise pick the language.
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  // The browser asks before a reload with unsaved text.
  page.on('dialog', (d) => void d.accept());
  await bootApp(page);
  await stubFiles(page, disk);
  await setWidth(page, width);
  await openFile(page);
  await press(page.getByRole('button', { name: 'Edit', exact: true }));

  const editor = page.getByTestId('file-editor');
  const text = editor.locator('textarea');
  await expect(text).toHaveValue(disk.content);
  await press(text);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(TYPED);
  await expect(text).toHaveValue(ON_DISK + TYPED);
  return { editor, text, save: editor.getByRole('button', { name: 'Save', exact: true }) };
}

async function openFile(page: Page): Promise<void> {
  // A phone keeps Files in the block menu; the tablet's header (768px and
  // wider, a phone's project included) has it out.
  const files = page.getByTestId(actionTestId('files')).first();
  await files.or(page.getByTestId(actionTestId('block-menu')).first()).first().waitFor();
  if (!(await files.isVisible())) await press(page.getByTestId(actionTestId('block-menu')).first());
  await press(files);
  await press(page.getByText('notes.txt', { exact: true }).first());
}

for (const [from, to] of [
  [768, 767],
  [767, 768],
] as const) {
  test(`unsaved text survives ${from} -> ${to} -> ${from}`, async ({ page }) => {
    const { editor, text } = await openEditor(page, newDisk(), from);
    await expect(editor.getByText('Unsaved changes')).toBeVisible();

    for (const width of [to, from]) {
      await setWidth(page, width);
      await expect(page.getByTestId('file-editor')).toHaveCount(1);
      await expect(text).toHaveValue(ON_DISK + TYPED);
      await expect(editor.getByText('Unsaved changes')).toBeVisible();
    }
  });
}

test('a poll the save overtook is not shown as a conflict', async ({ page }) => {
  const disk = newDisk();
  const { editor, text, save } = await openEditor(page, disk, 1024);

  // A poll goes out and reads the disk before the save, but its answer is
  // held until the save has landed.
  const poll = hold();
  disk.holdReads = poll.promise;
  const before = disk.reads;
  await expect.poll(() => disk.reads, { timeout: 8000 }).toBeGreaterThan(before);
  disk.holdReads = null;
  await press(save);
  await expect(editor.getByText('Saved', { exact: true })).toBeVisible();

  poll.release();
  await page.waitForTimeout(500);
  // Counted once rather than awaited: the next poll, a few seconds on, would
  // clear a wrong banner and let a retrying assertion pass anyway.
  expect(await page.getByTestId('file-editor-conflict').count()).toBe(0);
  expect(await text.inputValue()).toBe(ON_DISK + TYPED);
  expect(await editor.getByText('Saved', { exact: true }).count()).toBe(1);
});

test('a save in flight is still in flight after crossing', async ({ page }) => {
  const disk = newDisk();
  const { editor, text, save } = await openEditor(page, disk, 1024);

  const write = hold();
  disk.holdWrites = write.promise;
  await press(save);
  await expect(editor.getByText('Saving…')).toBeVisible();

  await setWidth(page, 700);
  await expect(text).toHaveValue(ON_DISK + TYPED);
  await expect(editor.getByText('Saving…')).toBeVisible();
  await expect(save).toBeDisabled();

  write.release();
  await expect(editor.getByText('Saved', { exact: true })).toBeVisible();
  expect(disk.writes).toBe(1);
  expect(disk.content).toBe(ON_DISK + TYPED);
});

test('a save that fails after crossing says so', async ({ page }) => {
  const disk = newDisk();
  const { editor, text, save } = await openEditor(page, disk, 1024);

  const write = hold();
  disk.holdWrites = write.promise;
  disk.failWrites = true;
  await press(save);
  await expect(editor.getByText('Saving…')).toBeVisible();

  await setWidth(page, 700);
  write.release();
  await expect(editor.getByText(/disk full/)).toBeVisible();
  await expect(editor.getByText('Unsaved changes')).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(text).toHaveValue(ON_DISK + TYPED);
});

/** The page ended without being asked, as a phone ends one in the background. */
async function comeBack(page: Page): Promise<void> {
  await page.reload();
  await openFile(page);
}

test('unsaved text is offered again after the page has gone', async ({ page }) => {
  const disk = newDisk();
  const { editor, text, save } = await openEditor(page, disk, 700);
  await comeBack(page);

  const strip = page.getByTestId('kept-draft-strip');
  await expect(strip).toBeVisible();
  await press(strip.getByRole('button', { name: 'Continue' }));
  await expect(text).toHaveValue(ON_DISK + TYPED);
  await expect(editor.getByText('Unsaved changes')).toBeVisible();
  await expect(page.getByTestId('file-editor-conflict')).toHaveCount(0);

  await press(save);
  await expect(editor.getByText('Saved', { exact: true })).toBeVisible();
  expect(disk.content).toBe(ON_DISK + TYPED);
  await comeBack(page);
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(strip).toHaveCount(0);
});

test('text saved as the page went is not offered later as unsaved', async ({ page }) => {
  const disk = newDisk();
  await openEditor(page, disk, 700);
  disk.content = ON_DISK + TYPED;
  disk.hash = 'h1';
  await comeBack(page);
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();

  disk.content = 'theirs\n';
  disk.hash = 'h2';
  await comeBack(page);
  await expect(page.getByText('theirs')).toBeVisible();
  await expect(page.getByTestId('kept-draft-strip')).toHaveCount(0);
});

test('a file changed while the page was gone is a conflict, and a discard is for good', async ({ page }) => {
  const disk = newDisk();
  const { text } = await openEditor(page, disk, 1024);
  disk.content = 'theirs\n';
  disk.hash = 'h9';
  await comeBack(page);

  await press(page.getByRole('button', { name: 'Edit', exact: true }));
  await expect(text).toHaveValue(ON_DISK + TYPED);
  await expect(page.getByTestId('file-editor-conflict')).toBeVisible();

  await comeBack(page);
  const strip = page.getByTestId('kept-draft-strip');
  await press(strip.getByRole('button', { name: 'Discard' }));
  await press(page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }));
  await expect(strip).toHaveCount(0);
  await comeBack(page);
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(strip).toHaveCount(0);
});
