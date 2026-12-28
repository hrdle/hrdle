import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** With the next key guessed, a press near an edge goes to the likelier key; the keys look and answer the same otherwise. */

const DICTIONARY = gunzipSync(
  readFileSync(join(import.meta.dirname, '../../../../backend/src/services/keyboard/mozc-words.txt.gz')),
);
const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const key = (page: Page, name: string) => kb(page).getByRole('button', { name, exact: true }).first();
const composing = (page: Page) => page.locator('[data-composing-text]');

async function open(page: Page, on: boolean, more: Record<string, string> = {}) {
  await page.addInitScript(
    (stored) => {
      for (const [k, v] of Object.entries(stored)) localStorage.setItem(k, v);
    },
    { 'hrdle-language': 'ja', ...(on ? { 'hrdle-keyboard-predict-keys': 'true' } : {}), ...more },
  );
  await bootApp(page, { withAgentPane: true });
  await page.route('**/api/keyboard/dictionary*', (route) => route.fulfill({ contentType: 'text/plain', body: DICTIONARY }));
  await page.route('**/api/keyboard/words', (route) => route.fulfill({ json: { words: [] } }));
  await page.goto('/?hitAreas');
  await openChatView(page);
  await draft(page).click();
  await expect(kb(page)).toBeVisible();
}

/** Until the guesses are there, nothing is drawn over the keys. */
const guessing = (page: Page) =>
  expect
    .poll(async () => {
      // Drawn again as the keyboard is.
      await key(page, 'さ').tap();
      await key(page, '削除').tap();
      await key(page, 'さ').tap();
      const drawn = await page.locator('[data-hit-areas]').evaluate((el: HTMLCanvasElement) =>
        [...(el.getContext('2d')?.getImageData(0, 0, el.width, el.height).data ?? [])].some((v) => v > 0),
      );
      await key(page, '削除').tap();
      return drawn;
    }, { timeout: 30_000 })
    .toBe(true);

/** Where in a key, from its left and top edges; a negative one from the right or the bottom. Followed by a flick. */
async function touch(page: Page, name: string, fromLeft: number, fromTop: number, flick = [0, 0]) {
  const box = await key(page, name).boundingBox();
  if (!box) throw new Error(`no key ${name}`);
  const x = box.x + (fromLeft < 0 ? box.width + fromLeft : fromLeft);
  const y = box.y + (fromTop < 0 ? box.height + fromTop : fromTop);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; flick.some(Boolean) && i <= 4; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (flick[0] * i) / 4, y: y + (flick[1] * i) / 4 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** A press this far inside the middle of an edge. */
const NEAR = 1;
const middle = async (page: Page, name: string) => {
  const box = await key(page, name).boundingBox();
  if (!box) throw new Error(`no key ${name}`);
  return { w: box.width / 2, h: box.height / 2 };
};

test.describe('the next key guessed', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test('off, a press is for the key it is on', async ({ page }) => {
    await open(page, false);
    const { w } = await middle(page, 'は');
    await key(page, 'ま').tap();
    await touch(page, 'は', w, NEAR);
    await expect(composing(page)).toHaveText('まは');
  });

  test('on, one near an edge is for the likelier key beyond it, flicked too, and one in the middle is not', async ({ page }) => {
    await open(page, true);
    await guessing(page);
    const { w, h } = await middle(page, 'は');
    await key(page, 'ま').tap();
    await touch(page, 'は', w, NEAR);
    await expect(composing(page)).toHaveText('まさ');
    await key(page, '削除').tap();
    // The one after a deletion is taken as it is.
    await touch(page, 'は', w, NEAR);
    await expect(composing(page)).toHaveText('まは');
    for (let i = 0; i < 2; i++) await key(page, '削除').tap();

    await key(page, 'ま').tap();
    await key(page, '削除').tap();
    await key(page, 'ま').tap();
    await touch(page, 'は', w, NEAR, [0, -40]);
    await expect(composing(page)).toHaveText('ます');
    for (let i = 0; i < 2; i++) await key(page, '削除').tap();

    await key(page, 'ま').tap();
    await touch(page, 'は', w, h / 2 + 1);
    await expect(composing(page)).toHaveText('まは');
  });

  test('strong, one further from the edge is for the likelier key too, and one in the middle still is not', async ({ page }) => {
    const further = 6;
    for (const strong of [false, true]) {
      await open(page, true, { 'hrdle-keyboard-predict-strongly': String(strong) });
      await guessing(page);
      const { w, h } = await middle(page, 'は');
      await key(page, 'ま').tap();
      await touch(page, 'は', w, further);
      await expect(composing(page)).toHaveText(strong ? 'まさ' : 'まは');
      for (let i = 0; i < 2; i++) await key(page, '削除').tap();
      await key(page, 'ま').tap();
      await key(page, '削除').tap();
      await key(page, 'ま').tap();
      await touch(page, 'は', w, h / 2 + 1);
      await expect(composing(page)).toHaveText('まは');
      for (let i = 0; i < 2; i++) await key(page, '削除').tap();
    }
  });

  test('on, a key that types nothing keeps all of its area', async ({ page }) => {
    await open(page, true);
    await guessing(page);
    const { h } = await middle(page, '削除');
    await key(page, 'さ').tap();
    await key(page, 'ま').tap();
    await touch(page, '削除', NEAR, h);
    await expect(composing(page)).toHaveText('さ');
  });

  for (const on of [false, true]) {
    test(`${on ? 'on' : 'off'}, letters: h after t, on both layouts`, async ({ page }) => {
      await open(page, on, { 'hrdle-keyboard-layer-flick': 'true' });
      await key(page, 'かなと英字の切り替え').tap();
      const pqrs = await middle(page, 'pqrs');
      await key(page, 'tuv').tap();
      await touch(page, 'pqrs', pqrs.w, NEAR);
      await expect(draft(page)).toHaveValue(on ? 'tg' : 'tp');
      await key(page, '空白').tap();
      await kb(page).getByRole('button', { name: 'PC', exact: false }).first().tap();
      const g = await middle(page, 'g');
      await key(page, 't').tap();
      await touch(page, 'g', -NEAR, g.h);
      await expect(draft(page)).toHaveValue(on ? 'tg th' : 'tp tg');
    });
  }
});
