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
  const browse = (route: Route) => {
    const url = new URL(route.request().url());
    const mac = url.pathname.includes('/peers/mac/');
    const path = url.searchParams.get('path') ?? (mac ? '/Users/mac' : H);
    const names = mac ? (path === '/Users/mac' ? ['work'] : []) : TREE[path];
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
  await page.route('**/api/files/mkdir', (route) => {
    made.push(route.request().postDataJSON().path);
    return route.fulfill({ json: { success: true } });
  });
  const availability = (route: Route) =>
    route.fulfill({ json: { agents: Object.fromEntries((options.missing ?? []).map((a) => [a, { installed: false }])) } });
  await page.route('**/api/agents/availability', availability);
  await page.route('**/api/peers/mac/agents/availability', (route) => route.fulfill({ json: { agents: {} } }));
  await page.route('**/api/peers/projects', (route) =>
    options.projects === 'fail'
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: { projects: options.projects === 'empty' ? [] : PROJECTS } }),
  );
  await page.route('**/api/sessions', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    created.push(route.request().postDataJSON());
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

test('a typed path completes, and a name that is not there is made', async ({ page }) => {
  const { made } = await open(page);
  const field = page.getByTestId('place-field');
  await type(page, '~/repos/tr');
  await expect(page.getByTestId('place-row').first()).toContainText('trail-map');
  await field.fill('~/repos/new-site');
  await row(page, 'Create "new-site" and choose it').click();
  await expect.poll(() => made).toEqual([`${H}/repos/new-site`]);
  await expect(start(page)).toHaveText('Start in ~/repos/new-site');
});

test('a folder is made from the browser, as before', async ({ page }) => {
  const { made } = await open(page);
  await page.getByTestId('browse-chip').first().click();
  await page.getByRole('button', { name: 'New Folder' }).click();
  await page.getByPlaceholder('Folder name').fill('lab');
  await page.keyboard.press('Enter');
  await expect.poll(() => made).toEqual([`${H}/lab`]);
  await expect(start(page)).toHaveText('Start in ~/lab');
  await page.getByRole('button', { name: 'Back to the list' }).click();
  await expect(row(page, 'shop-api')).toBeVisible();
  await expect(start(page)).toHaveText('Start in ~/lab');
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
