import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/**
 * A toast covers neither Hrdle's keyboard, the field it types into, the
 * header, nor another toast: what is under one cannot be pressed while it is
 * up, a minute for an undo.
 */

const SPOTS = ['bottom-left', 'bottom-center', 'bottom-right', 'top-left', 'top-center', 'top-right'];
const SIZES = ['small', 'medium', 'large'];

/** From the modules the app itself loaded. */
async function inApp(page: Page, path: string, run: string) {
  await page.evaluate(
    async ([p, body]) => {
      const loaded = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(p)) ?? p;
      new Function('m', body)(await import(/* @vite-ignore */ loaded));
    },
    [path, run],
  );
}

/** An undo, then `notes` more. */
async function toasts(page: Page, notes = 1) {
  // Taken before it is drawn as one that can be undone, which stays up and has the buttons.
  await inApp(
    page,
    '/src/services/block-moves.ts',
    `m.showMoveNotice('Moved the block to window 2');
     Object.assign(m.getMoveUi().toast, { record: { expiresAt: Date.now() + 600000 }, elsewhere: true });`,
  );
  await expect(page.getByTestId('move-undo')).toBeVisible();
  for (let i = 0; i < notes; i++) {
    await inApp(page, '/src/utils/toast.ts', `m.showToast({ text: 'Note ${i}: this did not work, and it will be tried again.', error: true, ms: 600000 });`);
  }
  await expect(page.locator('[data-toaster] [role]')).toHaveCount(notes);
}

/** What each toast covers, and whether it is whole on the screen. */
const covered = (page: Page, keyboard: boolean) =>
  page.evaluate((withKeyboard) => {
    const rect = (s: string) =>
      [...document.querySelectorAll(s)].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    const hit = (a: DOMRect, b: DOMRect) =>
      a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    const note = rect('[data-toaster]')[0];
    const undo = rect('[data-testid="move-toast"]')[0];
    const found: string[] = [];
    if (!note || !undo || (withKeyboard && !rect('[data-soft-keyboard]').length)) return ['not up'];
    if (hit(note, undo)) found.push('each other');
    for (const [name, r] of [['note', note], ['undo', undo]] as const) {
      const things: [string, DOMRect[]][] = withKeyboard
        ? [
            ['keyboard', rect('[data-docked-keyboard], [data-soft-keyboard]')],
            ['header', rect('[data-keep-clear="header"]')],
            ['field', document.activeElement?.closest('[data-keep-clear="field"]') ? rect('[data-keep-clear="field"]') : []],
          ]
        : [];
      for (const [thing, boxes] of things) if (boxes.some((b) => hit(r, b))) found.push(`${name} on ${thing}`);
      if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) found.push(`${name} off screen`);
    }
    for (const b of document.querySelectorAll('[data-toaster] button, [data-testid="move-toast"] button')) {
      const r = b.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!at || !b.contains(at)) found.push(`${b.textContent} cannot be pressed`);
    }
    return found;
  }, keyboard);

async function boot(page: Page, chat = false, keyboard = true) {
  await page.addInitScript((visible) => {
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-floating-keyboard-visible', String(visible));
  }, keyboard);
  await bootApp(page, { withAgentPane: true });
  if (!chat) return;
  await openChatView(page);
  await page.getByTestId('chat-composer').locator('textarea').click();
  await expect(page.locator('[data-soft-keyboard]')).toBeVisible();
}

const box = (page: Page, selector: string) => page.locator(selector).boundingBox();
const toggleKeyboard = (page: Page) => page.getByRole('button', { name: /キーボード/ }).last().click();

/** Every size and spot of the keyboard on each screen, each with what a toast covers there. */
async function sweep(page: Page, screens: readonly (readonly [number, number])[]) {
  const wrong: string[] = [];
  for (const [width, height] of screens) {
    await page.setViewportSize({ width, height });
    for (const size of SIZES) {
      for (const spot of SPOTS) {
        await inApp(
          page,
          '/src/keyboard/placement.ts',
          `const [edge, align] = '${spot}'.split('-'); m.setKeyboardSize('${size}'); m.setKeyboardSpot({ edge, align });`,
        );
        await expect(page.locator(`[data-docked-keyboard="${spot}"]`)).toBeVisible();
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const found = await covered(page, true);
        if (found.length) wrong.push(`${width}x${height} ${size} ${spot}: ${found.join(', ')}`);
      }
    }
  }
  return wrong;
}

const TABLET = [[810, 1080], [1080, 810]] as const;
const SIDEWAYS = [[851, 393], [851, 340], [800, 360], [740, 360]] as const;

for (const view of ['terminal', 'chat'] as const) {
  for (const notes of [1, 2]) {
    test(`${view}, an undo and ${notes} more, wherever the keyboard is and at every size`, async ({ page }, info) => {
      test.skip(info.project.name === 'responsive-pc', 'touch screens only');
      const phone = info.project.name === 'responsive-mobile';
      const screens = phone ? SIDEWAYS : TABLET;
      await page.setViewportSize({ width: screens[0][0], height: screens[0][1] });
      await boot(page, view === 'chat');
      if (phone && view === 'terminal') await toggleKeyboard(page);
      await expect(page.locator('[data-soft-keyboard]')).toBeVisible();
      await toasts(page, notes);
      const wrong = await sweep(page, screens);
      // Three toasts and the chat's field are taller than some of these screens
      // under their header, which is then what gives way.
      const tight = phone && view === 'chat' && notes === 2;
      expect(tight ? wrong.filter((w) => !w.endsWith(': undo on header')) : wrong).toEqual([]);
    });
  }
}

test('on a phone, above the keyboard and back down once it is closed', async ({ page }, info) => {
  test.skip(info.project.name !== 'responsive-mobile', "the phone's keyboard");
  await boot(page);
  await toasts(page);
  const closed = await box(page, '[data-toaster]');
  await toggleKeyboard(page);
  await expect(page.locator('[data-soft-keyboard]')).toBeVisible();
  await expect.poll(() => covered(page, true)).toEqual([]);
  await toggleKeyboard(page);
  await expect(page.locator('[data-soft-keyboard]')).toHaveCount(0);
  expect(await box(page, '[data-toaster]')).toEqual(closed);
});

test("on a phone, over the chat's field and its keyboard", async ({ page }, info) => {
  test.skip(info.project.name !== 'responsive-mobile', "the phone's keyboard");
  await boot(page, true);
  await toasts(page, 2);
  await expect.poll(() => covered(page, true)).toEqual([]);
});

test('one toast on another with the keyboard closed', async ({ page }) => {
  await boot(page, false, false);
  await expect(page.locator('[data-soft-keyboard]')).toHaveCount(0);
  await toasts(page, 2);
  await expect.poll(() => covered(page, false)).toEqual([]);
});
