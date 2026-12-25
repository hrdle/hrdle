import { expect, type Route, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * A server that cannot be reached at startup is said so, with a way to try
 * again, rather than shown as a server with no sessions: from a phone the
 * two look the same, and only one of them is fixed by turning the VPN on.
 */
test('an unreachable server shows the error and Retry, and Retry fetches again', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  const network = { down: true };
  let sessionFetches = 0;
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/sessions') sessionFetches++;
  });

  await bootApp(page, { network });

  const error = page.getByText('Could not connect to server');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(error).toBeVisible();
  await expect(retry).toBeVisible();
  await expect(page.getByText('No sessions')).toHaveCount(0);
  // Not a screen that passes: still there once the fetch has long given up.
  await page.waitForTimeout(1500);
  await expect(error).toBeVisible();

  const before = sessionFetches;
  network.down = false;
  if (test.info().project.use.hasTouch) await retry.tap();
  else await retry.click();

  await expect.poll(() => sessionFetches).toBeGreaterThan(before);
  await expect(error).toHaveCount(0);
  await expect(retry).toHaveCount(0);
});

test('an unreachable server is said so in a browser that words the failure its own way', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-language', 'en');
    // As Safari does. The engine under test is Chromium.
    const real = window.fetch;
    window.fetch = (...args) =>
      real(...args).catch((err) => {
        throw err instanceof TypeError ? new TypeError('Load failed') : err;
      });
  });
  await bootApp(page, { network: { down: true } });
  await expect(page.getByText('Could not connect to server')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect(page.getByText('No sessions')).toHaveCount(0);
});

const DEMO = {
  id: 'demo',
  name: 'demo',
  instanceId: 'demo-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastAccessedAt: '2026-01-01T00:00:00.000Z',
  state: 'idle',
  currentPath: '/home/dev/project',
  agent: 'claude',
  theme: 'default',
};

/** The list is asked for again after a while, so an earlier request may be gone. */
async function answerAll(held: Route[]) {
  for (const route of held) {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [DEMO] }) }).catch(() => {});
  }
}

for (const withSocket of [false, true]) {
  test(`a server that comes back is picked up without Retry${withSocket ? ', with the socket pushing the list' : ''}`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
    const network = { down: true };
    let sessionFetches = 0;
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/sessions') sessionFetches++;
    });

    // With `sessions`, the local server is a peer and its socket pushes the
    // list once the peer list can be fetched, as a reconnecting app sees it.
    await bootApp(page, { network, ...(withSocket ? { sessions: [DEMO] } : {}) });

    const error = page.getByText('Could not connect to server');
    await expect(error).toBeVisible();
    const before = sessionFetches;
    network.down = false;

    await expect.poll(() => sessionFetches, { timeout: 8000 }).toBeGreaterThan(before);
    await expect(error).toHaveCount(0, { timeout: 8000 });
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    if (withSocket) await expect(page.getByText('demo').first()).toBeVisible();
  });
}

test('a fetch that Retry overtook does not put the error back when it fails', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  const network = { down: true };
  await bootApp(page, { network, sessions: [DEMO] });
  const error = page.getByText('Could not connect to server');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();

  // The next automatic fetch gets no answer, as through a VPN still
  // connecting; everything after it goes through.
  let hung: Route | null = null;
  await page.route(/\/api\/sessions(\?|$)/, async (route) => {
    if (!hung) {
      hung = route;
      return;
    }
    await route.fallback();
  });
  await expect.poll(() => hung !== null, { timeout: 9000 }).toBe(true);
  network.down = false;
  if (test.info().project.use.hasTouch) await retry.tap();
  else await retry.click();
  await expect(page.getByText('demo').first()).toBeVisible();
  await expect(error).toHaveCount(0);

  await (hung as unknown as Route).abort('failed');
  await page.waitForTimeout(700);
  // Counted once: the automatic retry would clear a wrong error within 5s.
  expect(await error.count()).toBe(0);
  expect(await retry.count()).toBe(0);
});

test('a list that takes long is loading, not a server that cannot be reached', async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { sessions: [DEMO] });
  const held: Route[] = [];
  await page.route(/\/api\/sessions(\?|$)/, async (route) => {
    held.push(route);
  });
  await page.reload();
  const loading = page.getByRole('status').filter({ hasText: 'Fetching sessions' });
  await expect(loading).toBeVisible();
  // Past the ten seconds any other request is given.
  await page.waitForTimeout(12_000);
  await expect(loading).toBeVisible();
  await expect(page.getByText('Could not connect to server')).toHaveCount(0);
  await expect(page.getByText(/Tailscale/)).toHaveCount(0);
  await expect(page.getByText(/^Waiting for the list of sessions \(\d+s\)$/)).toBeVisible();
  await expect(page.getByText(/Waiting for server response/)).toHaveCount(0);
  const long = page.getByText('This is taking a while');
  await expect(long).toHaveCount(0);
  await expect(long).toBeVisible({ timeout: 25_000 });
  await expect(loading).toBeVisible();
  await answerAll(held);
  await expect(loading).toHaveCount(0);
  await expect(page.getByText('demo').first()).toBeVisible();
});

test('a server that takes connections and answers nothing is said to be unreachable', async ({ page }) => {
  test.setTimeout(45_000);
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page, { sessions: [DEMO] });
  await page.route('**/api/**', () => {});
  let authChecks = 0;
  await page.route(/\/api\/auth\/required/, async (route) => {
    // The first is the login check, which has to pass to reach the list.
    if (authChecks++ === 0) await route.fallback();
  });
  await page.reload();
  await expect(page.getByText(/^Waiting for server response/)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/Waiting for the list/)).toHaveCount(0);
  await expect(page.getByText('Could not connect to server')).toBeVisible({ timeout: 15_000 });
});

test('the error goes away once the server answers anything, before its list does', async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  const network = { down: true };
  await bootApp(page, { network, sessions: [DEMO] });
  const error = page.getByText('Could not connect to server');
  await expect(error).toBeVisible();

  const held: Route[] = [];
  await page.route(/\/api\/sessions(\?|$)/, async (route) => {
    held.push(route);
  });
  network.down = false;
  const loading = page.getByRole('status').filter({ hasText: 'Fetching sessions' });
  await expect(loading).toBeVisible({ timeout: 10_000 });
  await expect(error).toHaveCount(0);
  await page.waitForTimeout(7000);
  await expect(loading).toBeVisible();
  await expect(error).toHaveCount(0);

  await answerAll(held);
  await expect(page.getByText('demo').first()).toBeVisible();
});
