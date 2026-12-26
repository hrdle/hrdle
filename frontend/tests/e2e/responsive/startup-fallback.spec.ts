import { expect, type Page, type Route, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * index.html draws a stand-in when the app has not appeared within four
 * seconds. Late is not never: it has to go once the app is there.
 */

// The entry as the dev server names it, and as a build does.
const ENTRY = /\/src\/main\.tsx|\/assets\/index-[^/]*\.js/;

const standIn = (page: Page) => page.locator('#fallback');
const app = (page: Page) => page.locator('#root > *').first();
const clear = (page: Page) => page.getByRole('button', { name: 'Clear cache & reload' });

/** Hold the entry back, and return what lets it through. */
async function holdEntry(page: Page) {
  const held: Route[] = [];
  let open = false;
  await page.route(ENTRY, async (route) => {
    if (open) await route.fallback();
    else held.push(route);
  });
  return async () => {
    open = true;
    for (const route of held.splice(0)) await route.continue();
  };
}

async function press(page: Page, name: string) {
  const button = page.getByRole('button', { name });
  if (test.info().project.use.hasTouch) await button.tap();
  else await button.click();
}

/** What a finger in the middle of the screen would land on. */
const middleIsStandIn = (page: Page) =>
  page.evaluate(() => !!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('#fallback'));

for (const sideways of [false, true]) {
  test(`the stand-in goes once a late app appears${sideways ? ', on a screen turned sideways' : ''}`, async ({ page }, info) => {
    if (sideways) {
      const { width, height } = page.viewportSize() as { width: number; height: number };
      await page.setViewportSize({ width: height, height: width });
    }
    const release = await holdEntry(page);
    const booted = bootApp(page);
    await expect(standIn(page)).toBeVisible({ timeout: 10_000 });
    expect(await middleIsStandIn(page)).toBe(true);
    await page.screenshot({ path: info.outputPath('stand-in.png') });

    await release();
    await booted;
    await expect(standIn(page)).toBeHidden();
    expect(await middleIsStandIn(page)).toBe(false);
    await page.screenshot({ path: info.outputPath('app.png') });
  });
}

test('an app that never appears leaves the stand-in up, with the error', async ({ page }) => {
  await page.route(ENTRY, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: 'throw new Error("broken bundle")' }),
  );
  await page.goto('/');
  await expect(standIn(page)).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('#fallback-log')).toContainText('broken bundle');
  await page.waitForTimeout(1000);
  await expect(standIn(page)).toBeVisible();
});

test('an app that appears late and then goes away brings the stand-in back', async ({ page }) => {
  await page.route(ENTRY, (route) => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/');
  await expect(standIn(page)).toBeVisible({ timeout: 10_000 });
  // React empties the root when an error reaches the top.
  await page.evaluate(() => document.getElementById('root')?.append(document.createElement('div')));
  await expect(standIn(page)).toBeHidden();
  await page.evaluate(() => {
    window.dispatchEvent(new ErrorEvent('error', { message: 'died after drawing' }));
    document.getElementById('root')?.replaceChildren();
  });
  await expect(standIn(page)).toBeVisible();
  await expect(page.locator('#fallback-log')).toContainText('died after drawing');
});

test('an app in time never shows the stand-in', async ({ page }) => {
  // One that came and went would look the same at the end.
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { standInDisplays: seen });
    new MutationObserver((records) => {
      for (const { target } of records) {
        if ((target as HTMLElement).id === 'fallback') seen.push((target as HTMLElement).style.display);
      }
    }).observe(document, { subtree: true, attributeFilter: ['style'] });
  });
  // Not the app itself, which on a slow machine may take the four seconds.
  await page.route(ENTRY, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.fulfill({
      contentType: 'text/javascript',
      body: 'document.getElementById("root").append(document.createElement("div"))',
    });
  });
  await page.goto('/');
  await expect(app(page)).toBeAttached();
  await page.waitForTimeout(4500);
  await expect(standIn(page)).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as { standInDisplays: string[] }).standInDisplays)).toEqual([]);
});

test('an app that appears while the cache is being cleared waits behind the stand-in for the reload', async ({ page }) => {
  // Clearing takes as long as the spec says.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('cleared')) return;
    const names = caches.keys.bind(caches);
    caches.keys = () =>
      new Promise((resolve) => {
        Object.assign(window, {
          finishClearing: () => {
            sessionStorage.setItem('cleared', '1');
            resolve(names());
          },
        });
      });
  });
  const release = await holdEntry(page);
  const booted = bootApp(page);
  await expect(clear(page)).toBeVisible({ timeout: 10_000 });
  await page.evaluate(() => caches.open('stale'));
  await press(page, 'Clear cache & reload');
  await expect(page.locator('#fallback-log')).toHaveText('Clearing...');

  await release();
  await booted;
  await page.waitForTimeout(500);
  await expect(standIn(page)).toBeVisible();

  const reloaded = page.waitForEvent('load');
  await page.evaluate(() => (window as unknown as { finishClearing: () => void }).finishClearing());
  await reloaded;
  await expect(app(page)).toBeAttached();
  await expect(standIn(page)).toBeHidden();
  expect(await page.evaluate(() => caches.has('stale'))).toBe(false);
});

test('a clear that cannot start does not keep the stand-in over the app', async ({ page }) => {
  // As over plain HTTP, where a page has neither.
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'caches');
    Reflect.deleteProperty(Navigator.prototype, 'serviceWorker');
  });
  const release = await holdEntry(page);
  const booted = bootApp(page);
  await expect(clear(page)).toBeVisible({ timeout: 10_000 });
  await press(page, 'Clear cache & reload');
  await release();
  await booted;
  await expect(standIn(page)).toBeHidden();
});
