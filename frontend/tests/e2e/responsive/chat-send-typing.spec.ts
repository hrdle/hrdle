import { type Page, expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/**
 * What is written while a prompt is on its way belongs to the next one: it
 * outlives the answer, and a prompt that did not go comes back in front of it.
 */

test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

const composer = (page: Page) => page.getByTestId('chat-composer');
const field = (page: Page) => composer(page).locator('textarea');
const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const sendButton = (page: Page) => composer(page).getByRole('button', { name: '送信', exact: true });
const touch = () => test.info().project.name !== 'responsive-pc';

/** The chat, with a prompt that is answered when the test says so. */
async function open(page: Page, options: Parameters<typeof bootApp>[1] = {}) {
  const prompts: { text: string; images: string[] }[] = [];
  const waiting: ((ok: boolean) => void)[] = [];
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page, { withAgentPane: true, ...options });
  await page.route('**/blocks/**/prompt', async (route) => {
    prompts.push(route.request().postDataJSON());
    const ok = await new Promise<boolean>((resolve) => waiting.push(resolve));
    await route.fulfill(ok ? { json: {} } : { status: 500, json: { error: 'gone' } });
  });
  await openChatView(page);
  await field(page).click();
  await page.waitForTimeout(400);
  const answer = async (ok: boolean, onScreen = true) => {
    await expect.poll(() => waiting.length).toBe(1);
    waiting.shift()?.(ok);
    if (ok || !onScreen) await page.waitForTimeout(300);
    else await expect(composer(page).getByText(/gone/)).toBeVisible();
  };
  return { prompts, answer };
}

async function press(page: Page) {
  if (touch()) await sendButton(page).tap();
  else await sendButton(page).click();
}

for (const ok of [true, false]) {
  const kept = (typed: string) => (ok ? typed : `first\n${typed}`);

  test.describe(ok ? 'once it has gone' : 'when it did not go', () => {
    test('what was typed is there, the caret after it', async ({ page }) => {
      const { prompts, answer } = await open(page);
      await field(page).fill('first');
      await press(page);
      await field(page).focus();
      await page.keyboard.insertText('n');
      await page.keyboard.insertText('ew');
      await page.keyboard.press('ArrowLeft');
      await answer(ok);
      await expect(field(page)).toHaveValue(kept('new'));
      await page.keyboard.insertText('X');
      await expect(field(page)).toHaveValue(kept('neXw'));
      expect(prompts).toEqual([{ text: 'first', images: [] }]);
    });

    test('a conversion under way goes on', async ({ page }) => {
      const { answer } = await open(page);
      await field(page).fill('first');
      await press(page);
      await field(page).focus();
      await field(page).evaluate((el) => {
        const events: string[] = [];
        Object.assign(window, { events });
        for (const type of ['compositionstart', 'compositionend']) el.addEventListener(type, () => events.push(type));
      });
      const cdp = await page.context().newCDPSession(page);
      const compose = (text: string) =>
        cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await compose('か');
      await compose('かん');
      await answer(ok);
      await compose('かんじ');
      await expect(field(page)).toHaveValue('かんじ');
      await cdp.send('Input.insertText', { text: '漢字' });
      await expect(field(page)).toHaveValue(kept('漢字'));
      expect(await page.evaluate(() => (window as unknown as { events: string[] }).events)).toEqual(['compositionstart', 'compositionend']);
    });

    test("what was written on Hrdle's keyboard is there", async ({ page }) => {
      test.skip(!touch(), 'touch screens only');
      const { answer } = await open(page);
      const key = (name: string | RegExp) => kb(page).getByRole('button', { name, exact: typeof name === 'string' }).first();
      await field(page).fill('first');
      await press(page);
      if (!(await kb(page).count())) await field(page).tap();
      await key('か').tap();
      await key('な').tap();
      await answer(ok);
      await key(/確定/).tap();
      // The word being composed is the keyboard's until it is committed, so the
      // box had nothing in it to keep the prompt that came back apart from.
      await expect(field(page)).toHaveValue(ok ? 'かな' : 'firstかな');
    });
  });
}

test('a prompt that did not go is all that is in the box when nothing was written since', async ({ page }) => {
  const { answer } = await open(page);
  await field(page).fill('first\nsecond');
  await press(page);
  await answer(false);
  await expect(field(page)).toHaveValue('first\nsecond');
});

test('the box is empty at once, and a second press neither sends nor stops', async ({ page }) => {
  const { prompts, answer } = await open(page, { indicatorState: 'processing' });
  const keys: string[] = [];
  await page.route('**/blocks/**/keys', (route) => {
    keys.push(route.request().postData() ?? '');
    return route.fulfill({ json: {} });
  });
  await field(page).fill('first');
  const at = await sendButton(page).boundingBox();
  if (!at) throw new Error('no send');
  await press(page);
  await expect(field(page)).toHaveValue('');
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(sendButton(page)).toBeDisabled();
  await answer(true);
  expect(prompts).toHaveLength(1);
  expect(keys).toEqual([]);
});

test('an image pasted meanwhile stays for the next prompt', async ({ page }) => {
  const { prompts, answer } = await open(page);
  await page.route('**/api/images', (route) =>
    route.fulfill({ json: { path: '/tmp/next.png', filename: 'next.png' } }));
  await field(page).fill('first');
  await press(page);
  await field(page).evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([1])], 'next.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await answer(true);
  await expect(sendButton(page)).toBeEnabled();
  await press(page);
  await answer(true);
  expect(prompts[1]).toEqual({ text: '', images: ['/tmp/next.png'] });
});

test('a prompt that did not go is in the box after the chat was left meanwhile', async ({ page }) => {
  const { answer } = await open(page);
  await field(page).fill('first');
  await press(page);
  await field(page).focus();
  await page.keyboard.insertText('new');
  await answerOffScreen();
  await openChatView(page);
  await expect(field(page)).toHaveValue('first\nnew');

  async function answerOffScreen() {
    const control = page.getByTestId('action-chat').first();
    const terminal = control.getByRole('button', { name: 'Terminal', exact: true });
    await ((await terminal.count()) > 0 ? terminal : control).click();
    await expect(composer(page)).toHaveCount(0);
    await answer(false, false);
  }
});
