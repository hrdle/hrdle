import { type Page, expect, test } from '@playwright/test';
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
  await page.getByPlaceholder('空欄で自動生成').filter({ visible: true }).tap();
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
