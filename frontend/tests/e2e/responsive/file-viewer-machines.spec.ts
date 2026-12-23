import { expect, type Locator, type Page, test } from '@playwright/test';
import { actionTestId } from '../../../src/actions/sessionActions';
import { OPEN_FILE_EVENT } from '../../../src/utils/codex-sandbox-links';
import { OPEN_WORKSPACE_EVENT } from '../../../src/utils/workspace-link';
import { bootApp } from './fixtures';

/**
 * Two machines with the same directory: what the file viewer shows and what it
 * changes are on the machine of the session on screen, and text not saved yet
 * goes only when someone says so.
 */

const DIR = '/home/dev/project';
const at = '2026-01-01T00:00:00.000Z';
const session = (id: string) => ({
  id, name: id, instanceId: `${id}-1`, createdAt: at, lastAccessedAt: at, state: 'idle', currentPath: DIR, agent: 'claude', theme: 'default',
});
// A peer's id is in this shape, which is how a session key is told from a bare id.
const PEER = { id: 'p_1a2b', nickname: 'mac-mini', url: 'https://mac-mini.example.ts.net:5924', color: '#a855f7', status: 'online' };

type Machine = 'here' | 'there';
interface Disks {
  text: Record<Machine, string>;
  /** Every change asked for, as `machine endpoint`. */
  changes: string[];
  /** Reads fail as they do with no connection. */
  down: boolean;
  /** Sends the peer's sessions again, the one with no directory in `dir`. */
  locate: (dir: string) => void;
}

async function boot(page: Page): Promise<Disks> {
  const disks: Disks = { text: { here: 'on here\n', there: 'on there\n' }, changes: [], down: false, locate: () => {} };
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { sessions: [session('work-here')], peerSessions: [session('work-there')] });
  await page.route('**/api/peers', (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ peers: [{ id: 'local', nickname: 'here', url: '', status: 'online' }, PEER] }) }),
  );
  await page.route(/\/api\/(peers\/[^/]+\/)?files\//, async (route) => {
    const url = new URL(route.request().url());
    const machine: Machine = url.pathname.includes(`/peers/${PEER.id}/`) ? 'there' : 'here';
    const endpoint = url.pathname.split('/').pop() ?? '';
    const only = `only-${machine}.txt`;
    let body: unknown = {};
    if (endpoint === 'list') {
      const files = ['notes.txt', only].map((name) => ({
        name, path: `${DIR}/${name}`, type: 'file', size: 8, modifiedAt: at, isHidden: false, extension: 'txt',
      }));
      body = { path: DIR, parentPath: '/home/dev', files };
    } else if (endpoint === 'browse') {
      if (disks.down) return route.abort('internetdisconnected');
      body = { path: '/home/dev', directories: [] };
    } else if (endpoint === 'read') {
      if (disks.down) return route.abort('internetdisconnected');
      const path = url.searchParams.get('path');
      const content = path?.endsWith('notes.txt') ? disks.text[machine] : 'another file\n';
      body = { file: { path, content, encoding: 'utf-8', mimeType: 'text/plain', size: content.length, truncated: false, hash: content } };
    } else if (['write', 'delete', 'rename', 'mkdir', 'upload'].includes(endpoint)) {
      disks.changes.push(`${machine} ${endpoint}`);
      if (endpoint === 'write' && route.request().postDataJSON().path === `${DIR}/notes.txt`) disks.text[machine] = route.request().postDataJSON().content;
      body = { success: true, hash: disks.text[machine] };
    } else if (endpoint === 'changes' || endpoint === 'git-changes') {
      body = { changes: [] };
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
  });
  const nowhere = { ...session('nowhere'), currentPath: undefined as string | undefined };
  const peerSends: Array<() => void> = [];
  await page.routeWebSocket('**/ws/**', (ws) => {
    const peer = ws.url().includes('mac-mini');
    const send = () =>
      ws.send(JSON.stringify({ type: 'sessions-updated', sessions: peer ? [session('work-there'), nowhere] : [session('work-here')] }));
    send();
    if (peer) peerSends.push(send);
  });
  disks.locate = (dir) => {
    nowhere.currentPath = dir;
    for (const send of peerSends) send();
  };
  await page.reload();
  await page.locator('#root > *').first().waitFor({ state: 'attached' });
  return disks;
}

async function press(target: Locator): Promise<void> {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.click();
}

async function openFiles(page: Page): Promise<void> {
  // Pressed before the session's directory has come, it opens the home instead.
  if (test.info().project.name === 'responsive-mobile') await expect(shown(page, /~\/project$/)).toHaveCount(1);
  await pressFiles(page);
}

async function pressFiles(page: Page): Promise<void> {
  const files = page.getByTestId(actionTestId('files')).first();
  await files.or(page.getByTestId(actionTestId('block-menu')).first()).first().waitFor();
  if (!(await files.isVisible())) {
    await press(page.getByTestId(actionTestId('block-menu')).first());
    // Pressed while the menu still slides in, the row beside it takes the click.
    await page.locator('.animate-sheet-in').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  }
  await press(files);
}

/**
 * To another session with the file viewer open. On a phone it covers the
 * screen, so the back gesture puts it away and it is opened again.
 */
async function switchTo(page: Page, name: string): Promise<void> {
  const phone = test.info().project.name === 'responsive-mobile';
  if (phone) await page.goBack();
  await press(
    phone
      ? page.getByRole('button', { name: 'Back to sessions' })
      : page.locator('[data-onboarding="session-list"]').filter({ visible: true }).first(),
  );
  await press(page.getByText(name, { exact: true }).filter({ visible: true }).last());
  if (!phone) return;
  // Its row in the list is drawn before the session is the open one.
  await expect(page.getByText('Connecting').filter({ visible: true })).toHaveCount(1);
  await page.waitForTimeout(500);
  await openFiles(page);
}

const shown = (page: Page, text: string | RegExp) => page.getByText(text, { exact: true }).filter({ visible: true });
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name }).filter({ visible: true });

async function editNotes(page: Page): Promise<Locator> {
  await press(shown(page, 'notes.txt').first());
  await press(button(page, 'Edit'));
  return page.getByTestId('file-editor').locator('textarea').filter({ visible: true });
}

/** Out of the file just made, where the list is not beside it. */
async function backToList(page: Page): Promise<void> {
  const create = button(page, 'New or upload');
  const back = button(page, /^Back/).last();
  await expect(async () => {
    if ((await create.count()) === 0) await press(back);
    await expect(create).toHaveCount(1, { timeout: 500 });
  }).toPass();
}

/** As a file's link in the chat does, with whatever is open left open. */
async function fileLink(page: Page, name: string, peerId?: string): Promise<void> {
  await page.evaluate(
    ([event, path, peerId]) => window.dispatchEvent(new CustomEvent(event as string, { detail: { path, peerId } })),
    [OPEN_FILE_EVENT, `${DIR}/${name}`, peerId],
  );
}

test('switching to the same directory on another machine changes files there', async ({ page }) => {
  test.slow();
  const disks = await boot(page);
  await openFiles(page);
  await expect(shown(page, 'only-here.txt')).toHaveCount(1);

  await switchTo(page, 'work-there');
  await expect(shown(page, 'only-there.txt').first()).toBeVisible();
  await expect(shown(page, 'only-here.txt')).toHaveCount(0);

  const done: string[] = [];
  const reached = async (endpoint: string) => {
    done.push(`there ${endpoint}`);
    await expect.poll(() => disks.changes).toEqual(done);
  };

  await press(button(page, 'New or upload'));
  await press(button(page, 'New file'));
  await page.locator('#file-create-name').fill('new.md');
  await press(button(page, 'Create'));
  await reached('write');
  // The new file opens in the editor.
  await page.getByTestId('file-editor').waitFor();
  await backToList(page);

  await press(button(page, 'New or upload'));
  await press(button(page, 'New folder'));
  await page.locator('#file-create-name').fill('drafts');
  await press(button(page, 'Create'));
  await reached('mkdir');
  await backToList(page);

  await press(button(page, 'New or upload'));
  const chooser = page.waitForEvent('filechooser');
  await press(button(page, /^Upload$/));
  await (await chooser).setFiles({ name: 'up.txt', mimeType: 'text/plain', buffer: Buffer.from('up') });
  await reached('upload');

  await shown(page, 'only-there.txt').first().click({ button: 'right' });
  await press(button(page, 'Rename or move'));
  await page.locator('form input:visible').last().fill('renamed.txt');
  await press(button(page, /^Rename$/));
  await reached('rename');

  await shown(page, 'only-there.txt').first().click({ button: 'right' });
  await press(button(page, /^Delete/).last());
  await press(button(page, /^Delete/).last());
  await reached('delete');

  const text = await editNotes(page);
  await expect(text).toHaveValue('on there\n');
  await text.fill('typed for there\n');
  await press(button(page, 'Save'));
  await reached('write');
  expect(disks.text).toEqual({ here: 'on here\n', there: 'typed for there\n' });
});

/** To another session as a link or a notification does, which leaves an editor without being asked about it. */
async function followLink(page: Page, workspaceId: string, peerId?: string): Promise<void> {
  await page.evaluate(
    ([event, workspaceId, peerId]) => window.dispatchEvent(new CustomEvent(event as string, { detail: { workspaceId, peerId } })),
    [OPEN_WORKSPACE_EVENT, workspaceId, peerId],
  );
}

test('unsaved text stays on its machine across a switch and back', async ({ page }) => {
  const disks = await boot(page);
  await openFiles(page);
  await (await editNotes(page)).fill('typed for here\n');

  await followLink(page, 'work-there', PEER.id);
  await expect(shown(page, 'only-there.txt')).toHaveCount(1);
  await expect(await editNotes(page)).toHaveValue('on there\n');

  await followLink(page, 'work-here');
  const text = page.locator('textarea:visible').last();
  await expect(text).toHaveValue('typed for here\n');
  await expect(shown(page, 'Unsaved changes')).toHaveCount(1);
  expect(disks.changes).toEqual([]);
  await press(button(page, 'Save'));
  await expect.poll(() => disks.changes).toEqual(['here write']);
  expect(disks.text).toEqual({ here: 'typed for here\n', there: 'on there\n' });
});

test('a link to the same path on another machine opens that machine\'s file', async ({ page }) => {
  await boot(page);
  const link = (peerId?: string) => fileLink(page, 'notes.txt', peerId);
  // The layout that hears the link is up once its own control is.
  await openFiles(page);
  await link();
  await expect(shown(page, 'on here')).toHaveCount(1);
  await link(PEER.id);
  await expect(shown(page, 'on there')).toHaveCount(1);
  await expect(shown(page, 'on here')).toHaveCount(0);
});

const ASK = 'Discard your changes?';

test('a link to another file asks before unsaved text goes', async ({ page }) => {
  await boot(page);
  await openFiles(page);
  const text = await editNotes(page);
  await text.fill('typed\n');

  await fileLink(page, 'only-here.txt');
  await expect(shown(page, ASK)).toHaveCount(1);
  await press(button(page, 'Keep editing'));
  await expect(shown(page, ASK)).toHaveCount(0);
  await expect(text).toHaveValue('typed\n');

  await fileLink(page, 'only-here.txt');
  await press(button(page, /^Discard$/));
  await expect(shown(page, 'another file')).toHaveCount(1);
  await expect(page.getByTestId('file-editor')).toHaveCount(0);
});

test('a link to the file being edited leaves its text alone, even with no connection', async ({ page }) => {
  const disks = await boot(page);
  await openFiles(page);
  const text = await editNotes(page);
  await text.fill('typed\n');
  disks.down = true;
  await fileLink(page, 'notes.txt');
  await page.waitForTimeout(500);
  await expect(text).toHaveValue('typed\n');
  await expect(shown(page, ASK)).toHaveCount(0);
});

test('unsaved text outlives the back gesture, closing the files and a reload', async ({ page }) => {
  await boot(page);
  await openFiles(page);
  const text = await editNotes(page);
  await text.fill('typed\n');

  await page.evaluate(() => window.history.back());
  await expect(shown(page, ASK)).toHaveCount(1);
  await press(button(page, 'Keep editing'));
  await expect(text).toHaveValue('typed\n');

  if (test.info().project.name !== 'responsive-mobile') {
    const files = page.getByTestId(actionTestId('files')).first();
    await press(files);
    await expect(text).toHaveCount(0);
    await press(files);
    await expect(text).toHaveValue('typed\n');
  }

  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.dismiss();
  });
  await page.evaluate(() => {
    window.setTimeout(() => window.location.reload());
  });
  await expect.poll(() => asked).toEqual(['beforeunload']);
  await expect(text).toHaveValue('typed\n');

  await press(button(page, 'Save'));
  await expect(shown(page, 'Saved')).toHaveCount(1);
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test("while a session's directory is not known, the last machine's files cannot be reached", async ({ page }) => {
  const disks = await boot(page);
  await openFiles(page);
  await (await editNotes(page)).fill('typed for here\n');

  await followLink(page, 'nowhere', PEER.id);
  await expect(page.getByText('nowhere').filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByTestId('file-editor').filter({ visible: true })).toHaveCount(0);
  await expect(button(page, 'Save')).toHaveCount(0);

  disks.locate(DIR);
  await expect(shown(page, 'only-there.txt')).toHaveCount(1);
  expect(disks.changes).toEqual([]);

  await followLink(page, 'work-here');
  await expect(page.getByTestId('file-editor').locator('textarea').filter({ visible: true })).toHaveValue('typed for here\n');
});

test('a file on a machine other than the open session\'s says which machine', async ({ page }) => {
  const disks = await boot(page);
  await openFiles(page);
  const machine = page.getByTestId('file-machine').filter({ visible: true });
  await expect(shown(page, 'only-here.txt')).toHaveCount(1);
  await expect(machine).toHaveCount(0);

  await fileLink(page, 'notes.txt', PEER.id);
  await expect(page.getByTestId('file-header').filter({ visible: true }).getByTestId('file-machine')).toHaveText('mac-mini');
  await press(button(page, 'Edit'));
  await page.getByTestId('file-editor').locator('textarea').filter({ visible: true }).fill('typed\n');
  await press(button(page, 'Save'));
  await expect(shown(page, 'Saved on mac-mini')).toHaveCount(1);

  await press(button(page, 'More actions'));
  await press(button(page, /^Delete/).last());
  await expect(shown(page, 'Delete this file on mac-mini? This cannot be undone.')).toHaveCount(1);
  await press(button(page, 'Cancel'));
  await page.keyboard.press('Escape');
  expect(disks.changes).toEqual(['there write']);

  // Its own session on screen, there is nothing to tell apart.
  await followLink(page, 'work-there', PEER.id);
  await expect(page.getByText('work-there').filter({ visible: true }).first()).toBeVisible();
  await expect(machine).toHaveCount(0);

  await fileLink(page, 'notes.txt');
  await expect(machine.first()).toHaveText('here');
});

test("a session whose directory stays unknown offers its machine's home", async ({ page }) => {
  const disks = await boot(page);
  await openFiles(page);
  await followLink(page, 'nowhere', PEER.id);
  await expect(page.getByText('nowhere').filter({ visible: true }).first()).toBeVisible();
  // The files cover a phone and are put away there, so their own control is what opens the home.
  const phone = test.info().project.name === 'responsive-mobile';
  const openHome = async () => {
    if (phone) await pressFiles(page);
    else await press(button(page, "Open this machine's home"));
  };
  if (!phone) await expect(shown(page, "This session's folder is not known.")).toHaveCount(1);

  disks.down = true;
  await openHome();
  await expect(shown(page, 'Could not open the home folder. The machine may not be connected.')).toHaveCount(1);
  await expect(shown(page, 'only-there.txt')).toHaveCount(0);

  disks.down = false;
  await openHome();
  await expect(shown(page, 'only-there.txt')).toHaveCount(1);
  await expect(shown(page, 'only-here.txt')).toHaveCount(0);
});
