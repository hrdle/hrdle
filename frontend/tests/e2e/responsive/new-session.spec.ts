import { expect, type Page, type Route, test } from '@playwright/test';
import { type BootOptions, bootApp } from './fixtures';

/**
 * A new session is a folder chosen and one press: the folders used lately
 * lead, and the list, the filter and the path all work without the history.
 */

const H = '/home/dev';
const TREE: Record<string, string[]> = {
  [H]: ['Documents', 'notes', 'repos'],
  [`${H}/repos`]: ['blog', 'shop-admin', 'shop-api', 'shop-web', 'trail-map'],
  [`${H}/repos/trail-map`]: [],
  [`${H}/repos/shop-admin`]: [],
  [`${H}/repos/shop-api`]: [],
  [`${H}/repos/shop-web`]: [],
  [`${H}/project`]: [],
  [`${H}/notes`]: [],
};
const PROJECTS = [
  { dirName: 'a', projectPath: `${H}/repos/shop-api`, projectName: 'shop-api', sessionCount: 3, latestModified: '2026-03-03T00:00:00Z', peerId: 'local' },
  { dirName: 'b', projectPath: `${H}/repos/shop-web`, projectName: 'shop-web', sessionCount: 1, latestModified: '2026-03-02T00:00:00Z', peerId: 'local' },
  { dirName: 'c', projectPath: `${H}/repos/deleted`, projectName: 'deleted', sessionCount: 1, latestModified: '2026-03-01T00:00:00Z', peerId: 'local' },
  { dirName: 'd', projectPath: '/Users/mac/work/site', projectName: 'site', sessionCount: 1, latestModified: '2026-03-01T00:00:00Z', peerId: 'mac' },
];

interface Opts extends BootOptions {
  projects?: 'ok' | 'fail' | 'empty';
  missing?: string[];
  /** A folder whose listing is answered only once this settles. */
  held?: { path: string; until: Promise<void> };
  /** The history is answered only once this settles. */
  historyHeld?: Promise<void>;
  /** Folders the file routes refuse, as they do one outside the home directory. */
  refused?: string[];
}

/**
 * Focus, then the text: the sheet draws again when the field takes the focus,
 * and a value set in the same instant is overwritten by that draw. A person's
 * first key comes after it.
 */
async function type(page: Page, text: string) {
  const field = page.getByTestId('place-field');
  await field.focus();
  await expect(field).toBeFocused();
  await field.fill(text);
}

async function open(page: Page, options: Opts = {}) {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, options);
  const made: string[] = [];
  const created: Record<string, unknown>[] = [];
  const browse = async (route: Route) => {
    const url = new URL(route.request().url());
    const mac = url.pathname.includes('/peers/mac/');
    const path = url.searchParams.get('path') ?? (mac ? '/Users/mac' : H);
    if (options.held?.path === path) await options.held.until;
    if (options.refused?.includes(path)) return route.fulfill({ status: 403, json: { error: 'Access denied' } });
    const names = mac ? ({ '/Users/mac': ['work'], '/Users/mac/work': ['site'], '/Users/mac/work/site': [] } as Record<string, string[]>)[path] : TREE[path];
    if (!names && !made.includes(path)) return route.fulfill({ status: 404, json: { error: 'Path not found' } });
    return route.fulfill({
      json: {
        path,
        parentPath: path.slice(0, path.lastIndexOf('/')),
        files: (names ?? []).map((name) => ({ name, path: `${path}/${name}`, type: 'directory', size: 0, modifiedAt: '2026-01-01T00:00:00.000Z', isHidden: false })),
      },
    });
  };
  await page.route('**/api/files/browse**', browse);
  await page.route('**/api/peers/mac/files/browse**', browse);
  const mkdir = (route: Route) => {
    made.push(route.request().postDataJSON().path);
    return route.fulfill({ json: { success: true } });
  };
  await page.route('**/api/files/mkdir', mkdir);
  await page.route('**/api/peers/mac/files/mkdir', mkdir);
  const availability = (route: Route) =>
    route.fulfill({ json: { agents: Object.fromEntries((options.missing ?? []).map((a) => [a, { installed: false }])) } });
  await page.route('**/api/agents/availability', availability);
  await page.route('**/api/peers/mac/agents/availability', (route) => route.fulfill({ json: { agents: {} } }));
  await page.route('**/api/peers/projects', async (route) => {
    await options.historyHeld;
    return options.projects === 'fail'
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: { projects: options.projects === 'empty' ? [] : PROJECTS } });
  });
  await page.route('**/api/sessions', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    created.push({ ...route.request().postDataJSON(), host: new URL(route.request().url()).host });
    return route.fulfill({ status: 201, json: { id: 'new', name: 'new', currentPath: H, agent: 'claude', state: 'idle' } });
  });
  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
  await expect(page.getByTestId('place-field')).toBeVisible();
  return { made, created };
}

const session = (name: string, path: string) => ({
  id: name, name, instanceId: `${name}-1`, createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z',
  state: 'idle', currentPath: path, agent: 'claude', theme: 'default',
});
const OPEN = [session('demo', `${H}/project`), session('notes', `${H}/notes`), session('second notes', `${H}/notes`)];

const start = (page: Page) => page.getByTestId('start-session');
const row = (page: Page, name: string | RegExp) => page.getByTestId('place-row').filter({ hasText: name });

test('a recent folder and one press start a session there', async ({ page }) => {
  const { created } = await open(page);
  // Nothing is chosen for the person, and no keyboard comes up unasked.
  await expect(start(page)).toBeDisabled();
  await expect(start(page)).toHaveText('Choose a folder to start');
  await expect(page.getByTestId('place-field')).not.toBeFocused();

  const rows = page.getByTestId('place-row');
  await expect(rows.first()).toContainText('shop-api');
  await rows.first().click();
  await expect(start(page)).toHaveText('Start in ~/repos/shop-api');
  await start(page).click();
  await expect.poll(() => created).toHaveLength(1);
  expect(created[0]).toMatchObject({ name: 'shop-api', workingDir: `${H}/repos/shop-api`, agent: 'claude' });
});

test('an open session\'s folder is offered once, with the session named', async ({ page }) => {
  await open(page, { sessions: OPEN });
  await expect(row(page, 'project')).toContainText('demo');
  await expect(row(page, 'notes')).toHaveCount(1);
});

for (const projects of ['fail', 'empty'] as const) {
  test(`history ${projects}: the open sessions and the browser still start one`, async ({ page }) => {
    const { created } = await open(page, { projects, sessions: OPEN });
    await expect(row(page, 'shop-api')).toHaveCount(0);
    await expect(row(page, 'project')).toBeVisible();
    if (projects === 'fail') await expect(page.getByText('Could not read recent folders')).toBeVisible();

    await page.getByTestId('browse-chip').first().click();
    await row(page, 'repos').click();
    await row(page, 'trail-map').click();
    await expect(start(page)).toHaveText('Start in ~/repos/trail-map');
    await start(page).click();
    await expect.poll(() => created.at(-1)).toMatchObject({ name: 'trail-map', workingDir: `${H}/repos/trail-map` });
  });
}

test('a folder that is gone says so and is not chosen', async ({ page }) => {
  await open(page);
  await row(page, 'deleted').click();
  await expect(row(page, 'deleted')).toContainText('Not found');
  await expect(row(page, 'deleted')).toBeDisabled();
  await expect(start(page)).toBeDisabled();
});

test('the field filters the rows and the folders beside them', async ({ page }) => {
  await open(page);
  await type(page, 'shop');
  await expect(page.getByTestId('place-row')).toHaveText([/shop-api/, /shop-web/, /shop-admin/]);
  await expect(page.getByText('In ~/repos')).toBeVisible();
  await row(page, 'shop-admin').click();
  await expect(start(page)).toHaveText('Start in ~/repos/shop-admin');
});

test('a typed path completes, and a name that is not there is made only when the session starts', async ({ page }) => {
  const { made, created } = await open(page);
  const field = page.getByTestId('place-field');
  await type(page, '~/repos/tr');
  await expect(page.getByTestId('place-row').first()).toContainText('trail-map');
  await field.fill('~/repos/new-site');
  await row(page, 'New folder "new-site"').click();
  await expect(row(page, 'New folder "new-site"')).toContainText('Made when you start');
  await expect(start(page)).toHaveText('Make ~/repos/new-site and start');
  expect(made).toEqual([]);
  await start(page).click();
  await expect.poll(() => created).toHaveLength(1);
  expect(made).toEqual([`${H}/repos/new-site`]);
  expect(created[0]).toMatchObject({ workingDir: `${H}/repos/new-site`, name: 'new-site' });
});

test('a new folder chosen and then given up leaves nothing behind', async ({ page }) => {
  const { made } = await open(page);
  await page.getByTestId('browse-chip').first().click();
  await page.getByRole('button', { name: 'New Folder' }).click();
  await page.getByPlaceholder('Folder name').fill('lab');
  await page.keyboard.press('Enter');
  await expect(row(page, 'lab')).toContainText('Made when you start');
  await expect(start(page)).toHaveText('Make ~/lab and start');
  // Another folder instead, and then the sheet closed.
  await row(page, 'repos').click();
  await expect(start(page)).toHaveText('Start in ~/repos');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('place-field')).toHaveCount(0);
  expect(made).toEqual([]);
});

test('a folder named in the browser is made at the start, and stays chosen back in the list', async ({ page }) => {
  const { made, created } = await open(page);
  await page.getByTestId('browse-chip').first().click();
  await page.getByRole('button', { name: 'New Folder' }).click();
  await page.getByPlaceholder('Folder name').fill('lab');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Back to the list' }).click();
  await expect(row(page, 'shop-api')).toBeVisible();
  await expect(start(page)).toHaveText('Make ~/lab and start');
  await start(page).click();
  await expect.poll(() => created).toHaveLength(1);
  expect(made).toEqual([`${H}/lab`]);
});

test('an answer from the machine left behind chooses nothing on the new one', async ({ page }) => {
  let answer = () => {};
  const until = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const { created } = await open(page, { sessions: [], peerSessions: [], held: { path: `${H}/repos`, until } });
  await page.getByTestId('browse-chip').filter({ hasText: '~/repos' }).click();
  await page.getByTestId('machine-picker').click();
  await page.getByTestId('machine-picker-list').getByRole('button', { name: 'mac-mini' }).click();
  await expect(row(page, 'site')).toBeVisible();
  answer();
  await page.waitForTimeout(500);
  await expect(start(page)).toBeDisabled();
  await expect(start(page)).toHaveText('Choose a folder to start');
  // What is started is the new machine's own folder, on that machine.
  await row(page, 'site').click();
  await expect(start(page)).toHaveText('Start in ~/work/site');
  await start(page).click();
  // With no session open the app has made its welcome one: the last is this sheet's.
  await expect.poll(() => created.at(-1)?.workingDir).toBe('/Users/mac/work/site');
  expect(created.at(-1)?.host).toContain('mac');
  expect(created.filter((c) => c.workingDir === `${H}/repos`)).toEqual([]);
});

test('a late "not there" from the machine left behind leaves the new choice', async ({ page }) => {
  let answer = () => {};
  const until = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await open(page, { sessions: [], peerSessions: [], held: { path: `${H}/repos/deleted`, until } });
  await row(page, 'deleted').click();
  await page.getByTestId('machine-picker').click();
  await page.getByTestId('machine-picker-list').getByRole('button', { name: 'mac-mini' }).click();
  await row(page, 'site').click();
  await expect(start(page)).toHaveText('Start in ~/work/site');
  answer();
  await page.waitForTimeout(500);
  await expect(start(page)).toHaveText('Start in ~/work/site');
});

test('an open session outside the home directory can be started in again', async ({ page }) => {
  const outside = '/srv/site';
  const { created } = await open(page, { sessions: [session('site', outside)], refused: [outside] });
  await row(page, 'site').click();
  await page.waitForTimeout(300);
  await expect(row(page, 'site')).toBeEnabled();
  await expect(start(page)).toHaveText('Start in /srv/site');
  await start(page).click();
  await expect.poll(() => created.at(-1)).toMatchObject({ workingDir: outside });
});

test('history that arrives late moves no row that was already there', async ({ page }) => {
  let answer = () => {};
  const historyHeld = new Promise<void>((resolve) => {
    answer = resolve;
  });
  // As many recent rows as this machine had last time.
  await page.addInitScript(() => localStorage.setItem('hrdle-new-session-recent-rows', JSON.stringify({ local: 3 })));
  await open(page, { sessions: OPEN, historyHeld });
  const y = async () => (await row(page, 'project').boundingBox())?.y;
  // A phone's sheet is still coming up from the bottom.
  let before: number | undefined;
  await expect
    .poll(async () => {
      const now = await y();
      const same = now === before;
      before = now;
      return same;
    }, { intervals: [200] })
    .toBe(true);
  answer();
  await expect(row(page, 'shop-api')).toBeVisible();
  expect(Math.abs(((await y()) ?? 0) - (before ?? 0))).toBeLessThan(1);
});

test('the name follows the folder until it is typed', async ({ page }) => {
  const { created } = await open(page, { sessions: [session('shop-api', `${H}/repos/shop-api`)] });
  await row(page, 'shop-api').click();
  const name = page.getByTestId('session-name-field');
  await expect(name).toContainText('shop-api-1');
  await name.click();
  await page.getByTestId('session-name').fill('orders');
  await start(page).click();
  await expect.poll(() => created.at(-1)).toMatchObject({ name: 'orders' });
});

test('the agent and the machine used last are chosen again', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-new-session-agent', 'codex');
    localStorage.setItem('hrdle-new-session-machine', 'mac');
  });
  await open(page, { sessions: [], peerSessions: [] });
  await expect(page.getByTestId('agent-picker')).toContainText('Codex');
  await expect(page.getByTestId('machine-picker')).toContainText('mac-mini');
  // The other machine's own history and home.
  await expect(row(page, 'site')).toContainText('~/work/site');
  await expect(row(page, 'shop-api')).toHaveCount(0);
});

test('"same as last time" is said only of what was used last', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-pc', 'said only where the settings stand beside the folders');
  await open(page, { sessions: [], peerSessions: [] });
  // Beside the two fields' labels, not inside the fields.
  const said = page.getByTestId('new-session-fields').getByText('Same as last time');
  await expect(page.getByTestId('machine-picker')).toContainText('here');
  await expect(page.getByTestId('new-session-fields').getByText('From the folder\'s name')).toBeVisible();
  await expect(said).toHaveCount(0);

  await row(page, 'shop-api').click();
  await start(page).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('hrdle-new-session-machine'))).toBe('local');
  await page.reload();
  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
  await expect(said).toHaveCount(2);
});

test('an agent used last that this machine lacks goes back to Claude, and says so', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-new-session-agent', 'codex'));
  await open(page, { missing: ['codex'] });
  await expect(page.getByTestId('agent-picker')).toContainText('Claude');
  await expect(page.getByTestId('agent-fallback')).toContainText('Codex');
  await expect(page.getByTestId('agent-install-hint')).toHaveCount(0);
});

test('another machine starts over: its folders, nothing chosen', async ({ page }) => {
  await open(page, { sessions: [], peerSessions: [] });
  await row(page, 'shop-api').click();
  await expect(start(page)).toBeEnabled();
  await page.getByTestId('machine-picker').click();
  await page.getByTestId('machine-picker-list').getByRole('button', { name: 'mac-mini' }).click();
  await expect(start(page)).toBeDisabled();
  await expect(row(page, 'site')).toBeVisible();
  await expect(row(page, 'shop-api')).toHaveCount(0);
});

test.describe('a phone held sideways', () => {
  test.skip(() => test.info().project.name !== 'responsive-mobile', 'phones only');
  test.use({ viewport: { width: 852, height: 393 }, screen: { width: 852, height: 393 } });

  test('the keyboard coming up leaves the first rows where they were', async ({ page }) => {
    await open(page, { sessions: OPEN });
    const scrolled = () =>
      page.getByTestId('place-field').evaluate((field) => {
        let el = field.parentElement;
        while (el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
        return el?.scrollTop;
      });
    expect(await scrolled()).toBe(0);
    // A finger, not `tap()`: that scrolls what it is about to press into view first,
    // which moves this list 14px before the touch and is nothing a person does.
    type Box = { x: number; y: number; width: number; height: number };
    let at = { x: 0, y: -1, width: 0, height: 0 };
    // The sheet is still coming up.
    await expect
      .poll(async () => {
        const now = (await page.getByTestId('place-field').boundingBox()) as Box;
        const same = now.y === at.y;
        at = now;
        return same;
      }, { intervals: [200] })
      .toBe(true);
    await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
    await expect(page.locator('[data-field-keyboard]')).toHaveCount(1);
    await page.waitForTimeout(1000);
    expect(await scrolled()).toBe(0);
    // Under the field, not behind it.
    const field = (await page.getByTestId('place-field').locator('..').boundingBox()) as { y: number; height: number };
    const heading = (await page.getByText('Recent folders').boundingBox()) as { y: number };
    expect(heading.y).toBeGreaterThanOrEqual(field.y + field.height);
  });
});
