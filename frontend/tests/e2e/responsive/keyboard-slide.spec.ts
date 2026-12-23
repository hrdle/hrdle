import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** The keyboard slides in from its edge, and what is laid out around it is in place from the start. */

/** Each frame from now on: where the keys and the box the layout measures are, and whether they slide. */
async function watch(page: Page) {
  await page.evaluate(() => {
    const frames: { keys: number; slot: number | null; moving: boolean }[] = [];
    Object.assign(window, { frames });
    const look = () => {
      const keys = document.querySelector('[data-soft-keyboard]')?.getBoundingClientRect();
      const slot = document.querySelector('[data-docked-keyboard], [data-field-keyboard="under"]')?.getBoundingClientRect();
      if (keys?.height) frames.push({ keys: keys.top, slot: slot?.top ?? null, moving: !!document.querySelector('[data-keyboard-in]') });
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

const settled = async (page: Page) => {
  await expect(page.locator('[data-soft-keyboard]')).toBeVisible();
  await expect(page.locator('[data-keyboard-in]')).toHaveCount(0);
  await page.waitForTimeout(100);
  return page.evaluate(() => (window as unknown as { frames: { keys: number; slot: number | null; moving: boolean }[] }).frames);
};

const boot = async (page: Page) => {
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-floating-keyboard-visible', 'false');
  });
  await bootApp(page, { withAgentPane: true, keyboardSlides: true });
};

const toggle = (page: Page) => page.getByRole('button', { name: /キーボード/ }).last().click();

test("a pane's keyboard comes up from below", async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  await boot(page);
  await watch(page);
  await toggle(page);
  const frames = await settled(page);
  const last = frames[frames.length - 1];
  expect(frames[0].moving).toBe(true);
  expect(frames[0].keys).toBeGreaterThan(last.keys + 50);
  for (const f of frames) expect(f.slot).toBe(last.slot);
});

test("the chat's comes up with its field", async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  await boot(page);
  await openChatView(page);
  await watch(page);
  await page.getByTestId('chat-composer').locator('textarea').click();
  const frames = await settled(page);
  expect(frames[0].moving).toBe(true);
  expect(frames[0].keys).toBeGreaterThan(frames[frames.length - 1].keys + 50);
});

test('at the top edge it comes from above', async ({ page }, info) => {
  test.skip(info.project.name !== 'responsive-tablet', 'where it can sit at the top');
  await boot(page);
  await page.evaluate(async () => {
    const at = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/keyboard/placement.ts'));
    (await import(/* @vite-ignore */ at ?? '')).setKeyboardSpot({ edge: 'top', align: 'center' });
  });
  await watch(page);
  await toggle(page);
  const frames = await settled(page);
  expect(frames[0].keys).toBeLessThan(frames[frames.length - 1].keys - 50);
});

test('not under reduced motion', async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page);
  await watch(page);
  await toggle(page);
  const frames = await settled(page);
  expect(frames.some((f) => f.moving)).toBe(false);
  expect(new Set(frames.map((f) => f.keys)).size).toBe(1);
});
