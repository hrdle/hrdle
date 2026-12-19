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
  await page.route('**/api/sessions', async (route) => {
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
