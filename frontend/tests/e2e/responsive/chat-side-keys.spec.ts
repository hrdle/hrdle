import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** Esc, Tab and the arrows in the chat: at the right end of the keyboard's band, with no row of their own. */

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const key = (page: Page, name: string) => kb(page).getByRole('button', { name, exact: true });
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const ARROWS = '矢印（動かす向きにフリック）';
const KEYS = [ARROWS, 'Esc', 'Tab'];

const box = async (page: Page, name: string) => {
  const b = await key(page, name).boundingBox();
  if (!b) throw new Error(`no ${name}`);
  return b;
};

/** Presses the middle of a place, whatever is there by then. */
const press = (page: Page, b: { x: number; y: number; width: number; height: number }) =>
  page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);

test.describe('the keys at the end of the band in the chat', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page, { withAgentPane: true });
    await openChatView(page);
    await draft(page).click();
    await expect(kb(page)).toBeVisible();
  });

  test('are beside paste, right above the letters', async ({ page }) => {
    const sizes = test.info().project.name === 'responsive-mobile' ? [360, 393, 420] : [page.viewportSize()?.width ?? 0];
    for (const width of sizes) {
      await page.setViewportSize({ width, height: page.viewportSize()?.height ?? 727 });
      const paste = await box(page, '貼り付け');
      const letter = await box(page, 'か');
      const keys = await Promise.all(KEYS.map((k) => box(page, k)));
      let left = paste.x + paste.width;
      for (const b of keys) {
        expect(b.x).toBeGreaterThan(left);
        expect(Math.abs(b.y + b.height / 2 - (paste.y + paste.height / 2))).toBeLessThan(2);
        left = b.x + b.width;
      }
      expect(letter.y - (keys[0].y + keys[0].height)).toBeLessThan(8);
      // The arrows are over the middle of the letters, and the last key ends where they do.
      expect(Math.abs(keys[0].x + keys[0].width / 2 - letter.x - letter.width / 2)).toBeLessThan(1);
      const erase = await kb(page).locator('button').evaluateAll((els) => Math.max(...els.map((el) => el.getBoundingClientRect().right)));
      expect(Math.abs(left - erase)).toBeLessThan(1);
    }
  });

  test('give their place to the candidates, and come back', async ({ page }) => {
    await key(page, 'か').click();
    for (const k of KEYS) await expect(key(page, k)).toBeHidden();
    await key(page, '↵').or(kb(page).getByRole('button', { name: '確定' })).first().click();
    for (const k of KEYS) await expect(key(page, k)).toBeVisible();
  });

  test('stay after an @ that finds no file', async ({ page }) => {
    await key(page, '@').click();
    await expect(draft(page)).toHaveValue('@');
    await page.waitForTimeout(500);
    await expect(kb(page).getByText(/@ ?の後/)).toBeVisible();
    for (const k of KEYS) await expect(key(page, k)).toBeVisible();
  });

  test('leave a candidate that took their place to be picked at once', async ({ page }) => {
    const esc = await box(page, 'Esc');
    const picked = await page.evaluate(async (left) => {
      const keys = () => [...document.querySelectorAll<HTMLElement>('[data-soft-keyboard] button')];
      const press = (el: HTMLElement) => {
        const r = el.getBoundingClientRect();
        const init = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerId: 1 };
        el.dispatchEvent(new PointerEvent('pointerdown', init));
        el.dispatchEvent(new PointerEvent('pointerup', init));
        el.dispatchEvent(new MouseEvent('click', init));
      };
      const ka = keys().find((b) => b.textContent === 'か') as HTMLElement;
      for (let i = 0; i < 14; i++) press(ka);
      await new Promise((done) => requestAnimationFrame(done));
      const over = keys().find((b) => b.hasAttribute('data-candidate') && b.getBoundingClientRect().right > left);
      if (!over) throw new Error('no candidate where the keys were');
      press(over);
      return over.textContent;
    }, esc.x);
    await expect(draft(page)).toHaveValue(picked ?? '');
  });

  test('stay beside the candidates of a slash word, for its palette', async ({ page }) => {
    await key(page, '/').click();
    await expect(page.locator('[data-palette-entry], [role="option"]').first()).toBeVisible();
    for (const k of KEYS) await expect(key(page, k)).toBeVisible();
    await key(page, 'Esc').click();
    await expect(page.locator('[data-palette-entry], [role="option"]')).toHaveCount(0);
    await expect(draft(page)).toHaveValue('/');
  });

  for (const by of ['a candidate', 'Enter']) test(`do not take a press that was for a candidate, after ${by}`, async ({ page }) => {
    const stopped: string[] = [];
    await page.route('**/keys', (route) => {
      stopped.push(route.request().postData() ?? '');
      return route.fulfill({ json: { ok: true } });
    });
    const esc = await box(page, 'Esc');
    await key(page, 'か').click();
    await expect(key(page, 'Esc')).toBeHidden();
    await page.evaluate(
      ({ x, y, by }) => {
        const at = (type: string, target: Element) =>
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1 }));
        const all = [...document.querySelectorAll<HTMLElement>('[data-soft-keyboard] button')];
        const commit = all.find((b) => (by === 'Enter' ? /確定/.test(b.getAttribute('aria-label') ?? b.textContent ?? '') : b.textContent === 'カ'));
        if (!commit) throw new Error(`no ${by}`);
        if (by === 'Enter') {
          at('pointerdown', commit);
          at('pointerup', commit);
        } else commit.click();
        return new Promise<void>((done) =>
          requestAnimationFrame(() => {
            const under = document.elementFromPoint(x, y);
            if (under?.textContent !== 'Esc') throw new Error(`under the finger: ${under?.textContent}`);
            at('pointerdown', under);
            at('pointerup', under);
            under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            done();
          }),
        );
      },
      { x: esc.x + esc.width / 2, y: esc.y + esc.height / 2, by },
    );
    await page.waitForTimeout(500);
    expect(stopped).toEqual([]);
    // Later, it is Esc again.
    await press(page, esc);
    await expect.poll(() => stopped.length).toBe(1);
  });
});

test('the model\'s download beside the keys covers nothing', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-mobile', 'where the band is narrow');
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-language', 'ja');
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (!/\/api\/keyboard\/(engine\.wasm|model)/.test(String(input))) return fetch(input, init);
      const body = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new Uint8Array(1 << 20)) });
      return Promise.resolve(new Response(body, { headers: { 'Content-Length': '10000000' } }));
    };
  });
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await draft(page).click();
  const chip = kb(page).locator('[data-model-download-chip]');
  await expect(chip).toBeAttached();
  for (const width of [360, 393, 430]) {
    await page.setViewportSize({ width, height: 740 });
    const [paste, at, arrows] = [await box(page, '貼り付け'), await chip.boundingBox(), await box(page, ARROWS)];
    if (!at) throw new Error('no chip');
    expect(at.x, `${width}`).toBeGreaterThanOrEqual(paste.x + paste.width);
    expect(at.x + at.width, `${width}`).toBeLessThanOrEqual(arrows.x);
    expect(at.y + at.height, `${width}`).toBeLessThanOrEqual(paste.y + paste.height);
    const covered = await key(page, '貼り付け').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return ![r.left + 3, r.right - 3].every((x) => el.contains(document.elementFromPoint(x, r.top + r.height / 2)));
    });
    expect(covered, `${width}`).toBe(false);
  }
});
