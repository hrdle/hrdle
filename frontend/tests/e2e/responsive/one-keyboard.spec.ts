import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/**
 * Hrdle's keyboard and the system's are never up together. No system keyboard
 * comes up in this browser, so one is played: it takes the lower part of the
 * visible page, and goes when asked to, or does not.
 */

interface Played {
  up: (px: number, scale?: number) => void;
  /** The field's policy at each request to close it. */
  asked: (string | null)[];
  obeys: boolean;
  /** Up again this long after it was closed. */
  back?: number;
}
type PlayedWindow = Window & { played: Played };

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const field = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const system = (page: Page, px: number, scale = 1) =>
  page.evaluate(([px, scale]) => (window as unknown as PlayedWindow).played.up(px, scale), [px, scale] as const);
const asked = (page: Page) => page.evaluate(() => (window as unknown as PlayedWindow).played.asked);

/** `beside`: a tablet's keyboard for the panes is up, as it stays once asked for. */
async function boot(page: Page, obeys: boolean, beside = false) {
  await page.addInitScript(([obeys, beside]) => {
    localStorage.setItem('hrdle-language', 'ja');
    if (beside) localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
    const view = window.visualViewport as VisualViewport;
    let taken = 0;
    let zoom = 1;
    const played: Played = {
      asked: [],
      obeys,
      up: (px, scale = 1) => {
        taken = px;
        zoom = scale;
        view.dispatchEvent(new Event('resize'));
      },
    };
    Object.defineProperty(view, 'height', { get: () => (window.innerHeight - taken) / zoom });
    Object.defineProperty(view, 'scale', { get: () => zoom });
    Object.defineProperty(navigator, 'virtualKeyboard', {
      value: {
        hide: () => {
          played.asked.push(document.activeElement?.getAttribute('virtualkeyboardpolicy') ?? null);
          if (played.obeys) setTimeout(() => {
            played.up(0);
            if (played.back) setTimeout(() => played.up(300), played.back);
          }, 50);
        },
      },
    });
    (window as unknown as PlayedWindow).played = played;
  }, [obeys, beside] as const);
  await bootApp(page, { withAgentPane: true });
}

async function openChat(page: Page, obeys: boolean, beside = false) {
  await boot(page, obeys, beside);
  await openChatView(page);
  await field(page).tap();
  await expect(kb(page)).toBeVisible();
}

test.describe('one keyboard at a time', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test('the system keyboard coming up over the chat field is closed', async ({ page }) => {
    await openChat(page, true);
    await system(page, 300);
    await expect.poll(() => asked(page)).toEqual(['manual']);
    await page.waitForTimeout(700);
    await expect(kb(page)).toBeVisible();
    await expect(field(page)).toBeFocused();
    // Left on, Chrome would not close the system keyboard by itself any more.
    await expect(field(page)).not.toHaveAttribute('virtualkeyboardpolicy');
    expect(await asked(page)).toHaveLength(1);
  });

  test("one that does not close has the screen to itself, and Hrdle's is back after it with the word in it", async ({ page }) => {
    await openChat(page, false);
    await kb(page).locator('button').filter({ hasText: /^か$/ }).first().tap();
    await expect(kb(page).getByText('か', { exact: true }).first()).toBeVisible();
    await system(page, 300);
    await expect(kb(page)).toBeHidden();
    await expect(page.locator('[data-docked-keyboard]').filter({ visible: true })).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    // Its keys are not a hardware keyboard's, which would keep Hrdle's down.
    await page.keyboard.press('ArrowLeft');
    await system(page, 0);
    await expect(kb(page)).toBeVisible();
    await expect(field(page)).toHaveAttribute('inputmode', 'none');
    await kb(page).getByRole('button', { name: /確定/ }).first().tap();
    await expect(field(page)).toHaveValue('か');
  });

  test('one that keeps coming back is closed twice and then given way to, until it goes', async ({ page }) => {
    await openChat(page, true);
    const back = (ms?: number) => page.evaluate((ms) => { (window as unknown as PlayedWindow).played.back = ms; }, ms);
    await back(250);
    await system(page, 300);
    await expect(kb(page)).toBeHidden();
    // Focused again, as whatever brings it up may do.
    await field(page).evaluate((el: HTMLElement) => { el.blur(); el.focus(); });
    await page.waitForTimeout(3500);
    expect(await asked(page)).toHaveLength(2);
    await expect(kb(page)).toBeHidden();
    // Gone, Hrdle's is back, and the next one is closed again.
    await back();
    await system(page, 0);
    await expect(kb(page)).toBeVisible();
    await system(page, 300);
    await expect.poll(async () => (await asked(page)).length).toBe(3);
    await page.waitForTimeout(700);
    await expect(kb(page)).toBeVisible();
  });

  test('any other field: the app takes back the room it made', async ({ page }) => {
    await boot(page, false);
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<input id="plain" style="position:fixed;top:80px;left:10px;width:200px;height:44px;z-index:9000">');
    });
    const room = () => page.evaluate(() => getComputedStyle(document.getElementById('root') as HTMLElement).padding);
    const before = await room();
    await page.locator('#plain').tap();
    await expect(kb(page)).toBeVisible();
    const made = await room();
    await system(page, 300);
    await expect(kb(page)).toBeHidden();
    await expect.poll(room).toBe(before);
    await system(page, 0);
    await expect(kb(page)).toBeVisible();
    await expect.poll(room).toBe(made);
  });

  test("a password's system keyboard is left up, over the terminal's, which a tap on the pane brings back", async ({ page }) => {
    await boot(page, true, true);
    const pane = page.locator('.xterm-screen').first();
    await pane.tap();
    await expect(kb(page)).toBeVisible();
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<input id="secret" type="password" style="position:fixed;top:80px;left:10px;width:200px;height:44px;z-index:99999">');
      // As the system does: its keyboard goes with the field's focus.
      document.getElementById('secret')?.addEventListener('blur', () => (window as unknown as PlayedWindow).played.up(0));
    });
    await page.locator('#secret').tap();
    await system(page, 300);
    await expect(kb(page)).toBeHidden();
    expect(await asked(page)).toEqual([]);
    await expect(page.locator('#secret')).toBeFocused();
    await pane.tap({ position: { x: 60, y: 150 } });
    await expect(kb(page)).toBeVisible();
  });

  test('chosen with its key, the system keyboard is left alone', async ({ page }) => {
    await openChat(page, true, true);
    await kb(page).getByRole('button', { name: 'OS のキーボード' }).tap();
    await system(page, 300);
    await page.waitForTimeout(900);
    expect(await asked(page)).toEqual([]);
    // Nor is the terminal's keyboard beside it.
    await expect(kb(page).filter({ visible: true })).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await expect(page.getByRole('button', { name: 'Hrdle のキーボードに戻す' })).toBeVisible();
  });

  test('a pinch, the address bar and a screen being turned are not taken for one', async ({ page }) => {
    await openChat(page, false);
    await system(page, 0, 2);
    await page.waitForTimeout(500);
    await system(page, 56);
    await page.waitForTimeout(500);
    await system(page, 400);
    await page.waitForTimeout(100);
    await system(page, 0);
    await page.waitForTimeout(500);
    expect(await asked(page)).toEqual([]);
    await expect(kb(page)).toBeVisible();
  });
});
