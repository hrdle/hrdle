import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * What was open last time outlasts a first load the server did not give its
 * list to: one that has to be logged in to first, one that answered with an
 * error, and one that could not be reached. None is a server with no sessions.
 */

const at = '2026-01-01T00:00:00.000Z';
const session = (id: string) => ({
  id, name: id, instanceId: `${id}-1`, createdAt: at, lastAccessedAt: at, state: 'idle', currentPath: '/home/dev/project',
  blocks: [{ blockId: `%${id}`, isActive: true, currentCommand: 'zsh', currentPath: '/home/dev/project' }],
});
const SESSIONS = ['demo', 'notes', 'home'].map(session);
const LIST = /\/api\/sessions(\?|$)/;

const password = (page: Page) => page.getByLabel('Password');
const failed = (page: Page) => page.getByText('Could not get the list of sessions');

const saved = (page: Page) =>
  page.evaluate(() => ({
    active: localStorage.getItem('hrdle-last-session-id'),
    open: JSON.parse(localStorage.getItem('hrdle-open-sessions') ?? '[]') as string[],
  }));

/** With the list put away, only the session on screen is named. */
const expectInFront = (page: Page, name: string) =>
  expect(page.getByText(name, { exact: true }).filter({ visible: true }).first()).toBeVisible();

const BEFORE = { active: 'local:home', open: ['local:demo', 'local:home'] };
const WITH_NOTES = { active: 'local:notes', open: ['local:demo', 'local:home', 'local:notes'] };

interface Server {
  /** Every session the page asked to be made. */
  created: number;
  /** How many times this server was asked for its list. */
  asked: number;
}

/** A device that had `demo` and `home` open. The page is left on an empty one, for the spec to load the app from. */
async function wasOpen(page: Page): Promise<Server> {
  const server: Server = { created: 0, asked: 0 };
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { sessions: SESSIONS });
  await page.route(LIST, (route) => {
    if (route.request().method() === 'POST') {
      server.created++;
      return route.fulfill({ status: 500, json: { error: 'not in this spec' } });
    }
    server.asked++;
    return route.fallback();
  });
  await expect.poll(async () => (await saved(page)).active).toBe('local:demo');
  // Opened, not written to the storage: a tablet's layout remembers its panes apart.
  await page.evaluate(() => void window.dispatchEvent(new CustomEvent('hrdle-open-main', { detail: { workspaceId: 'home' } })));
  await expect.poll(() => saved(page)).toEqual(BEFORE);
  await expectInFront(page, 'home');
  await page.route('**/blank', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto('/blank');
  return server;
}

/** Has the server ask for a password. `stale` leaves a token it no longer takes. */
async function lockOut(page: Page, { stale = false } = {}) {
  const accepted = (headers: Record<string, string>) => headers.authorization === 'Bearer fresh';
  const refusal = { status: 401, json: { error: 'Authentication required' } };
  for (const path of [LIST, /\/api\/peers$/, /\/api\/main$/, /\/api\/auth\/me$/])
    await page.route(path, (route) => (accepted(route.request().headers()) ? route.fallback() : route.fulfill(refusal)));
  await page.route('**/api/auth/required', (route) => route.fulfill({ json: { required: true } }));
  await page.route('**/api/auth/login', (route) =>
    route.request().postDataJSON().password === 'right'
      ? route.fulfill({ json: { token: 'fresh' } })
      : route.fulfill({ status: 401, json: { error: 'Wrong password' } }),
  );
  if (stale) await page.evaluate(() => localStorage.setItem('hrdle-token', 'stale'));
}

async function logIn(page: Page, word = 'right') {
  await password(page).fill(word);
  await password(page).press('Enter');
}

const LINKS = [['a notification', '/?notify-session=notes'], ['a workspace link', '/?workspace=notes']] as const;

for (const stale of [false, true]) {
  const token = stale ? 'a login that ran out' : 'no login';
  for (const [name, path] of LINKS)
    test(`${name} opened with ${token} is in front after logging in, beside what was open before`, async ({ page }) => {
      const server = await wasOpen(page);
      await lockOut(page, { stale });
      await page.goto(path);
      await expect(password(page)).toBeVisible();
      expect(await saved(page)).toEqual(BEFORE);
      await logIn(page);
      await expect.poll(() => saved(page), { timeout: 15_000 }).toEqual(WITH_NOTES);
      await page.waitForTimeout(300);
      expect(await saved(page)).toEqual(WITH_NOTES);
      await expectInFront(page, 'notes');
      expect(server.created).toBe(0);
    });

  test(`what was open before is back after logging in, started with ${token}`, async ({ page }) => {
    const server = await wasOpen(page);
    await lockOut(page, { stale });
    await page.goto('/');
    await expect(password(page)).toBeVisible();
    await logIn(page, 'wrong');
    await expect(page.getByText('Wrong password')).toBeVisible();
    await logIn(page);
    await expect(page.locator('[data-onboarding="session-list"]').first()).toBeVisible();
    await page.waitForTimeout(300);
    expect(await saved(page)).toEqual(BEFORE);
    // Neither the list nor an empty layout: the session that was in front.
    await expect(page.getByRole('button', { name: 'Sessions', exact: true })).toHaveCount(0);
    await expectInFront(page, 'home');
    expect(server.created).toBe(0);
  });
}

test('a phone held sideways goes to what the notification named after logging in, too', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-mobile', 'only a phone is held sideways');
  await page.setViewportSize({ width: 851, height: 393 });
  await wasOpen(page);
  await lockOut(page);
  await page.goto('/?notify-session=notes');
  await logIn(page);
  await expect.poll(() => saved(page), { timeout: 15_000 }).toEqual(WITH_NOTES);
  await expectInFront(page, 'notes');
});

for (const [name, path] of LINKS)
  test(`${name} waits for a password that takes long to type`, async ({ page }) => {
    await page.clock.install();
    await wasOpen(page);
    await lockOut(page);
    await page.goto(path);
    await expect(password(page)).toBeVisible();
    await page.clock.runFor(60_000);
    await logIn(page);
    await page.clock.runFor(6000);
    await expect.poll(() => saved(page), { timeout: 15_000 }).toEqual(WITH_NOTES);
  });

for (const [what, answer] of [
  ['an error', { status: 500, body: 'Internal Server Error' }],
  ['something that is not a list', { contentType: 'text/html', body: '<html></html>' }],
] as const)
  for (const [name, path, after] of [['nothing', '/', BEFORE], ...LINKS.map(([n, p]) => [n, p, WITH_NOTES] as const)] as const)
    test(`a list answered with ${what} is asked for again and loses nothing, with ${name} followed`, async ({ page }) => {
      const server = await wasOpen(page);
      let broken = true;
      await page.route(LIST, (route) => (broken && route.request().method() === 'GET' ? route.fulfill(answer) : route.fallback()));
      await page.goto(path);
      await expect(failed(page)).toBeVisible();
      // Reached, so not a matter of the VPN.
      await expect(page.getByText(/Tailscale|Check that the server/)).toHaveCount(0);
      await page.waitForTimeout(500);
      expect(await saved(page)).toEqual(BEFORE);
      broken = false;
      await expect.poll(() => server.asked, { timeout: 8000 }).toBeGreaterThan(0);
      await expect(failed(page)).toHaveCount(0);
      await expect.poll(() => saved(page)).toEqual(after);
      await page.waitForTimeout(300);
      expect(await saved(page)).toEqual(after);
      await expectInFront(page, after === BEFORE ? 'home' : 'notes');
      expect(server.created).toBe(0);
    });

for (const [name, path] of LINKS)
  test(`${name} waits for a server that answers with errors for long`, async ({ page }) => {
    await page.clock.install();
    await wasOpen(page);
    let broken = true;
    for (const api of [LIST, /\/api\/peers$/])
      await page.route(api, (route) => (broken ? route.fulfill({ status: 500, body: 'Internal Server Error' }) : route.fallback()));
    await page.goto(path);
    await expect(failed(page)).toBeVisible();
    for (let i = 0; i < 6; i++) await page.clock.runFor(5000);
    broken = false;
    await page.clock.runFor(11_000);
    await expect.poll(() => saved(page), { timeout: 15_000 }).toEqual(WITH_NOTES);
    await expectInFront(page, 'notes');
  });

const unreachable = (page: Page) => page.getByText('Could not connect to server');

/**
 * Cuts the page off from the server until the returned function is called. The
 * sockets are cut too: none is opened until the peer list has been fetched.
 */
async function cutOff(page: Page) {
  let down = true;
  await page.route('**/api/**', (route) => (down ? route.abort('failed') : route.fallback()));
  return () => {
    down = false;
  };
}

/** Longer than a target is kept for, in steps that let the retries answer. */
async function waitLong(page: Page) {
  for (let i = 0; i < 6; i++) await page.clock.runFor(5000);
}

for (const [name, path] of LINKS)
  for (const sideways of [false, true])
    test(`${name} waits for a server that cannot be reached for long${sideways ? ', on a phone held sideways' : ''}`, async ({ page }) => {
      test.skip(sideways && test.info().project.name !== 'responsive-mobile', 'only a phone is held sideways');
      if (sideways) await page.setViewportSize({ width: 851, height: 393 });
      await page.clock.install();
      const server = await wasOpen(page);
      const reconnect = await cutOff(page);
      await page.goto(path);
      await expect(unreachable(page)).toBeVisible();
      await waitLong(page);
      await expect(unreachable(page)).toBeVisible();
      expect(await saved(page)).toEqual(BEFORE);
      reconnect();
      await page.clock.runFor(11_000);
      await expect.poll(() => saved(page), { timeout: 15_000 }).toEqual(WITH_NOTES);
      await expectInFront(page, 'notes');
      expect(server.created).toBe(0);
    });

test('of two notifications pressed while the server cannot be reached, the later one opens', async ({ page }) => {
  await page.clock.install();
  await wasOpen(page);
  const reconnect = await cutOff(page);
  await page.goto('/?notify-session=demo');
  await expect(unreachable(page)).toBeVisible();
  await waitLong(page);
  await page.evaluate(() => void window.dispatchEvent(new CustomEvent('hrdle-notification-click', { detail: { sessionId: 'notes' } })));
  await waitLong(page);
  reconnect();
  await page.clock.runFor(11_000);
  await expect.poll(() => saved(page), { timeout: 15_000 }).toEqual(WITH_NOTES);
  await page.clock.runFor(16_000);
  expect(await saved(page)).toEqual(WITH_NOTES);
  await expectInFront(page, 'notes');
});

test('the error stays while the list is asked for again', async ({ page }) => {
  await wasOpen(page);
  let asked = 0;
  await page.route(LIST, (route) => (++asked === 1 ? route.fulfill({ status: 500, body: 'Internal Server Error' }) : undefined));
  await page.goto('/');
  await expect(failed(page)).toBeVisible();
  await expect.poll(() => asked, { timeout: 8000 }).toBe(2);
  await page.waitForTimeout(500);
  await expect(failed(page)).toBeVisible();
});

test('a server that cannot be reached and then wants a login asks for it, and restores after it', async ({ page }) => {
  await wasOpen(page);
  await lockOut(page);
  let down = true;
  await page.route('**/api/**', (route) => (down ? route.abort('failed') : route.fallback()));
  await page.goto('/?workspace=notes');
  await expect(page.getByText('Could not connect to server')).toBeVisible();
  down = false;
  await expect(password(page)).toBeVisible({ timeout: 15_000 });
  await logIn(page);
  await expect.poll(() => saved(page), { timeout: 15_000 }).toEqual(WITH_NOTES);
});

test('a login that runs out while the error is on screen is asked for', async ({ page }) => {
  await wasOpen(page);
  await lockOut(page);
  await page.evaluate(() => localStorage.setItem('hrdle-token', 'stale'));
  let expired = false;
  await page.route('**/api/auth/me', (route) => (expired ? route.fallback() : route.fulfill({ json: { authenticated: true } })));
  await page.route(LIST, (route) => (expired ? route.fallback() : route.fulfill({ status: 500, body: 'Internal Server Error' })));
  await page.goto('/');
  await expect(failed(page)).toBeVisible();
  expired = true;
  await expect(password(page)).toBeVisible({ timeout: 15_000 });
  await logIn(page);
  await expectInFront(page, 'home');
  expect(await saved(page)).toEqual(BEFORE);
});

test('a list refused to a login the server takes is an error, not asked for in a loop', async ({ page }) => {
  const server = await wasOpen(page);
  await lockOut(page);
  await page.evaluate(() => localStorage.setItem('hrdle-token', 'fresh'));
  let asked = 0;
  await page.route(LIST, (route) => {
    asked++;
    return route.fulfill({ status: 401, json: { error: 'Authentication required' } });
  });
  await page.goto('/');
  await expect(failed(page)).toBeVisible();
  await page.waitForTimeout(1000);
  expect(asked).toBe(1);
  expect(await saved(page)).toEqual(BEFORE);
  expect(server.created).toBe(0);
});

test('a server that has no sessions still gets its first one, once', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { sessions: [] });
  await page.route('**/blank', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto('/blank');
  await page.evaluate(() => localStorage.removeItem('hrdle-last-session-id'));
  let created = 0;
  await page.route(LIST, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    created++;
    return route.fulfill({ status: 201, json: session('welcome') });
  });
  await page.goto('/');
  await expect.poll(async () => (await saved(page)).active).toBe('local:welcome');
  await page.waitForTimeout(500);
  expect(created).toBe(1);
});
