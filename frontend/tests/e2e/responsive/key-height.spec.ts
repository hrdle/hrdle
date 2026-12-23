import { type Locator, type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/**
 * A tablet's letter keys are a quarter taller than a phone's at the same
 * width, on every keyboard, face and size. A phone's are as they were.
 */

/** The keyboard at the large size, inside its slot's frame: the same on both devices. */
const WIDTH = 482.5;

const kb = (page: Page) => page.locator('[data-soft-keyboard]');

test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
  });
});

/** The rows of letters as drawn, and the keyboard's width. */
async function drawn(page: Page) {
  await expect(kb(page)).toHaveCount(1);
  return kb(page).evaluate((el) => {
    const grid = [...el.querySelectorAll<HTMLElement>('div')].find((d) => d.style.gridTemplateRows);
    if (!grid) throw new Error('no letters');
    const tops = new Map<number, number>();
    for (const key of grid.children) {
      const r = key.getBoundingClientRect();
      // Enter takes two rows.
      tops.set(Math.round(r.top), Math.min(tops.get(Math.round(r.top)) ?? Infinity, r.height));
    }
    return { rows: [...tops.values()], width: el.getBoundingClientRect().width };
  });
}

async function expectRows(page: Page, height: number, width?: number) {
  await expect
    .poll(async () => (await drawn(page)).rows.map((h) => Math.abs(h - height) < 0.6), { message: `${height}px` })
    .toEqual([true, true, true, true]);
  if (width !== undefined) expect(Math.abs((await drawn(page)).width - width)).toBeLessThan(1);
}

const dialogField = async (page: Page) => {
  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
  await page.getByTestId('place-field').filter({ visible: true }).tap();
};

test.describe('a tablet', () => {
  test.skip(() => test.info().project.name !== 'responsive-tablet', 'tablets only');

  for (const [size, scale] of [['small', 0.65], ['medium', 0.8], ['large', 1]] as const) {
    test(`${size}: the terminal, on every face`, async ({ page }) => {
      await page.addInitScript((s) => localStorage.setItem('hrdle-tablet-keyboard-size', s), size);
      await bootApp(page);
      await expectRows(page, 65 * scale, WIDTH * scale);
      const seen = new Set<string>();
      for (let i = 0; i < 3; i++) {
        seen.add(await kb(page).innerText());
        await expectRows(page, 65 * scale, WIDTH * scale);
        await kb(page).locator('button').filter({ hasText: /^(abc|あ|ABC|123)$/ }).last().tap();
      }
      expect(seen.size).toBeGreaterThan(1);
    });
  }

  test('a dialog and the chat have the terminal\'s', async ({ page }) => {
    await bootApp(page, { withAgentPane: true });
    await openChatView(page);
    await page.locator('[data-chat-field]').tap();
    await expectRows(page, 52, WIDTH * 0.8);
    await page.locator('[data-chat-field]').blur();
    await dialogField(page);
    await expect(page.locator('[data-field-keyboard]')).toHaveCount(1);
    const rows = await page.locator('[data-field-keyboard] [data-soft-keyboard]').evaluate((el) => {
      const grid = [...el.querySelectorAll<HTMLElement>('div')].find((d) => d.style.gridTemplateRows);
      return { h: grid?.children[1].getBoundingClientRect().height, w: el.getBoundingClientRect().width };
    });
    expect(rows.h).toBeCloseTo(52, 0);
    expect(rows.w).toBeCloseTo(WIDTH * 0.8, 0);
  });
});

test.describe('a new workspace on a short tablet, the keyboard above or below the dialog', () => {
  test.skip(() => test.info().project.name !== 'responsive-tablet', 'tablets only');

  const list = (page: Page) => page.getByTestId('directory-list').filter({ visible: true });

  /** How much of `el` can be seen and touched: what no box around it cuts off. */
  const seen = (el: Locator) =>
    el.evaluate((node) => {
      let { top, bottom } = node.getBoundingClientRect();
      for (let p = node.parentElement; p; p = p.parentElement) {
        if (getComputedStyle(p).overflowY === 'visible') continue;
        const r = p.getBoundingClientRect();
        top = Math.max(top, r.top);
        bottom = Math.min(bottom, r.bottom);
      }
      for (const k of document.querySelectorAll('[data-field-keyboard] [data-soft-keyboard]')) {
        const r = k.getBoundingClientRect();
        if (r.top < bottom && r.bottom > top) return 0;
      }
      return Math.max(0, bottom - top);
    });

  for (const [width, height] of [[960, 600], [1024, 700], [800, 500]] as const) {
    test.describe(`${width}x${height}`, () => {
      test.use({ viewport: { width, height }, screen: { width, height } });
      for (const spot of ['bottom-center', 'top-center']) {
        for (const size of ['medium', 'large']) {
          test(`${spot}, ${size}: a folder can be picked`, async ({ page }) => {
            await page.addInitScript(
              ([spot, size]) => {
                localStorage.setItem('hrdle-tablet-keyboard-spot', spot);
                localStorage.setItem('hrdle-tablet-keyboard-size', size);
              },
              [spot, size],
            );
            await bootApp(page);
            const asked: (string | null)[] = [];
            await page.route('**/api/files/browse**', (route) => {
              asked.push(new URL(route.request().url()).searchParams.get('path'));
              return route.fulfill({
                json: {
                  path: '/home/dev',
                  parentPath: '/home',
                  files: Array.from({ length: 14 }, (_, i) => ({
                    name: `project-${i}`, path: `/home/dev/project-${i}`, type: 'directory', size: 0, modifiedAt: '2026-01-01T00:00:00.000Z', isHidden: false,
                  })),
                },
              });
            });
            await dialogField(page);
            await expect(page.locator('[data-field-keyboard]')).toHaveCount(1);
            const field = page.getByTestId('place-field').filter({ visible: true });
            const start = page.getByTestId('start-session');
            await expect.poll(() => seen(field.locator('..'))).toBeGreaterThan(30);

            await page.getByTestId('new-session-fields').hover();
            await page.mouse.wheel(0, 1000);
            const home = page.getByTestId('browse-chip').first();
            await expect.poll(() => seen(home)).toBeGreaterThanOrEqual(32);
            await home.tap();
            const row = list(page).getByRole('button', { name: 'project-0', exact: true });
            await expect.poll(() => seen(row)).toBeGreaterThanOrEqual(32);
            await row.tap();
            // The keyboard went with the field's focus, and the action is in reach.
            await expect.poll(() => seen(start)).toBeGreaterThan(30);
            await expect.poll(() => asked.at(-1)).toBe('/home/dev/project-0');
          });
        }
      }
    });
  }
});

test.describe('a phone', () => {
  test.skip(() => test.info().project.name !== 'responsive-mobile', 'phones only');

  test('upright', async ({ page }) => {
    await bootApp(page);
    await page.locator('.xterm').first().tap();
    await expectRows(page, 52);
  });

  test.describe('sideways', () => {
    test.use({ viewport: { width: 851, height: 393 }, screen: { width: 851, height: 393 } });
    test('the terminal', async ({ page }) => {
      await bootApp(page);
      await page.locator('.xterm').first().tap();
      await expectRows(page, 52 * 0.8, WIDTH * 0.8);
    });
  });
});
