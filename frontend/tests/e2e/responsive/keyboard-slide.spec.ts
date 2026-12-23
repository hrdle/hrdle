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

/** Each frame from now on: the top of the keyboard going away, and of the chat's field. */
async function watchOut(page: Page) {
  await page.evaluate(() => {
    const out: { keys: number | null; field: number | null }[] = [];
    Object.assign(window, { out });
    const look = () => {
      const top = (s: string) => document.querySelector(s)?.getBoundingClientRect().top ?? null;
      out.push({ keys: top('[data-keyboard-leaving] > *'), field: top('[data-testid="chat-composer"]') });
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

const wentOut = async (page: Page) => {
  await expect(page.locator('[data-keyboard-leaving]')).toHaveCount(0);
  await expect(page.locator('[data-soft-keyboard]')).toHaveCount(0);
  await page.waitForTimeout(350);
  await expect(page.locator('[data-keyboard-leaving], [data-keyboard-in]')).toHaveCount(0);
  const all = await page.evaluate(() => (window as unknown as { out: { keys: number | null; field: number | null }[] }).out);
  return { all, going: all.filter((f): f is { keys: number; field: number | null } => f.keys !== null) };
};

for (const edge of ['bottom', 'top'] as const)
  test(`put away, a pane's keyboard goes out at the ${edge}`, async ({ page }, info) => {
    test.skip(info.project.name === 'responsive-pc' || (edge === 'top' && info.project.name === 'responsive-mobile'), 'where it can sit there');
    await boot(page);
    if (edge === 'top')
      await page.evaluate(async () => {
        const at = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/keyboard/placement.ts'));
        (await import(/* @vite-ignore */ at ?? '')).setKeyboardSpot({ edge: 'top', align: 'center' });
      });
    await watch(page);
    await toggle(page);
    await settled(page);
    await page.waitForTimeout(200);
    await watchOut(page);
    if (info.project.name === 'responsive-mobile') {
      const b = await page.locator('.xterm').first().boundingBox();
      if (!b) throw new Error('no terminal');
      await page.mouse.move(0, 0);
      const cdp = await page.context().newCDPSession(page);
      const at = (y: number) => [{ x: b.x + 100, y: b.y + y }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(60) });
      for (let y = 70; y <= 160; y += 15) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(y) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else await page.locator('[data-keep-clear="header"]').getByRole('button', { name: /キーボード/ }).click();
    const { going } = await wentOut(page);
    expect(going.length).toBeGreaterThan(2);
    const moved = going[going.length - 1].keys - going[0].keys;
    if (edge === 'bottom') expect(moved).toBeGreaterThan(50);
    else expect(moved).toBeLessThan(-50);
  });

test("the chat's goes down, and on a phone its field with it", async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  await boot(page);
  await openChatView(page);
  await watch(page);
  const field = page.getByTestId('chat-composer').locator('textarea');
  await field.click();
  await settled(page);
  await page.waitForTimeout(200);
  await watchOut(page);
  await field.evaluate((el) => (el as HTMLElement).blur());
  const { all, going } = await wentOut(page);
  expect(going.length).toBeGreaterThan(2);
  expect(going[going.length - 1].keys).toBeGreaterThan(going[0].keys + 50);
  if (info.project.name !== 'responsive-mobile') return;
  // Never lower than the keys: the two go down as one.
  const end = all[all.length - 1].field ?? 0;
  expect(going[0].field ?? 0).toBeLessThan(end - 50);
  for (const f of going) expect(Math.abs(f.keys - (f.field ?? 0) - (going[0].keys - (going[0].field ?? 0)))).toBeLessThan(2);
});

test('gone at once under reduced motion', async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page);
  await openChatView(page);
  const field = page.getByTestId('chat-composer').locator('textarea');
  await field.click();
  await expect(page.locator('[data-soft-keyboard]')).toBeVisible();
  await watchOut(page);
  await field.evaluate((el) => (el as HTMLElement).blur());
  expect((await wentOut(page)).going).toEqual([]);
});
