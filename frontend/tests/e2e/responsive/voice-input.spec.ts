import { type Page, expect, test } from '@playwright/test';
import { bootApp, layOutAgainAndHold, openChatView } from './fixtures';

/**
 * Dictation in the chat composer, against Chromium's own fake microphone (a
 * beep every second). The transcription is stubbed: what is under test is that
 * the browser records, what it sends, and where the words land.
 */
test.use({
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

interface SttCall {
  url: URL;
  body: Buffer;
}

async function openChat(
  page: Page,
  answer: () => { status: number; body: unknown } = () => ({ status: 200, body: { text: 'リリースして' } }),
) {
  const calls: SttCall[] = [];
  const prompts: string[] = [];
  // Every microphone the page opens, so a spec can ask whether it was let go.
  await page.addInitScript(() => {
    const tracks: MediaStreamTrack[] = [];
    Object.assign(window, { __micTracks: tracks });
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await open(constraints);
      tracks.push(...stream.getTracks());
      return stream;
    };
  });
  await bootApp(page, { withAgentPane: true });
  // After `bootApp`: Playwright asks the last-registered route first.
  await page.route('**/api/glasses/stt?**', async (route) => {
    calls.push({
      url: new URL(route.request().url()),
      body: route.request().postDataBuffer() ?? Buffer.alloc(0),
    });
    const { status, body } = answer();
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.route('**/blocks/**/prompt', async (route) => {
    prompts.push(route.request().postData() ?? '');
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await openChatView(page);
  await expect(page.getByTestId('chat-mic')).toBeVisible();
  return { calls, prompts };
}

const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const finish = (page: Page) => page.getByTestId('voice-bar').getByRole('button').last();
const cancel = (page: Page) => page.getByTestId('voice-bar').getByRole('button').first();
const micStates = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __micTracks: MediaStreamTrack[] }).__micTracks.map((t) => t.readyState),
  );

const isTouch = (page: Page) =>
  page.evaluate(() => navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches);

async function record(page: Page, ms = 1500) {
  await page.getByTestId('chat-mic').click();
  await expect(page.getByTestId('voice-bar').getByRole('button')).toHaveCount(2);
  await page.waitForTimeout(ms);
}

test.describe('voice input', () => {
  test('writes the words at the caret and sends nothing', async ({ page }) => {
    const { calls, prompts } = await openChat(page);
    await draft(page).fill('まず。次に確認');
    await draft(page).evaluate((ta: HTMLTextAreaElement) => {
      ta.focus();
      ta.setSelectionRange(3, 3);
    });

    await record(page);
    expect(await micStates(page)).toEqual(['live']);
    await finish(page).click();

    await expect(draft(page)).toHaveValue('まず。リリースして次に確認');
    // With a finger the box is let go of, so there is no caret to look at.
    if (!(await isTouch(page))) {
      expect(await draft(page).evaluate((ta: HTMLTextAreaElement) => ta.selectionStart)).toBe(9);
    }
    expect(await micStates(page)).toEqual(['ended']);
    expect(prompts).toEqual([]);

    expect(calls).toHaveLength(1);
    const [{ url, body }] = calls;
    expect(url.searchParams.get('format')).toBe('wav');
    expect(url.searchParams.get('source')).toBe('chat');
    expect(url.searchParams.get('session')).toBe('demo');
    expect(body.toString('ascii', 0, 4)).toBe('RIFF');
    expect(body.readUInt16LE(22)).toBe(1);
    expect(body.readUInt32LE(24)).toBe(16000);
    const seconds = (body.length - 44) / 32000;
    expect(seconds).toBeGreaterThan(1);
    expect(seconds).toBeLessThan(6);
  });

  test('the words land, and none written are lost, as the layout changes', async ({ page }) => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => { answer = resolve; });
    await openChat(page);
    await page.route('**/api/glasses/stt?**', async (route) => {
      await held;
      await route.fulfill({ json: { text: 'リリースして' } });
    });
    await draft(page).fill('まず。');
    await record(page);
    await finish(page).click();
    await page.waitForTimeout(500);
    await layOutAgainAndHold(page);
    answer();
    await expect(draft(page)).toHaveValue('まず。リリースして');
    await page.waitForTimeout(300);
    await expect(draft(page)).toHaveValue('まず。リリースして');
  });

  test('a cancelled recording leaves the draft alone and lets go of the microphone', async ({ page }) => {
    const { calls } = await openChat(page);
    await draft(page).fill('書きかけ');

    await record(page, 600);
    await cancel(page).click();

    await expect(page.getByTestId('chat-mic')).toBeVisible();
    await expect(draft(page)).toHaveValue('書きかけ');
    expect(await micStates(page)).toEqual(['ended']);
    expect(calls).toHaveLength(0);
  });

  test('leaving the page lets go of the microphone and keeps what was said', async ({ page }) => {
    await openChat(page);
    await record(page);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await micStates(page)).toEqual(['ended']);
    await expect(draft(page)).toHaveValue('リリースして');
  });

  test('a failed transcription can be sent again without speaking again', async ({ page }) => {
    let status = 502;
    const { calls } = await openChat(page, () =>
      status === 200 ? { status, body: { text: 'もう一度' } } : { status, body: { error: 'x' } },
    );
    await record(page);
    await finish(page).click();
    const notice = page.getByTestId('voice-notice');
    await expect(notice).toBeVisible();

    status = 200;
    await notice.getByRole('button').first().click();
    await expect(draft(page)).toHaveValue('もう一度');
    await expect(notice).toBeHidden();
    expect(calls[1].body.equals(calls[0].body)).toBe(true);
  });

  test('a refused microphone and a page without HTTPS each say so', async ({ page }) => {
    const { calls } = await openChat(page);
    const notice = page.getByTestId('voice-notice');

    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.reject(new DOMException('denied', 'NotAllowedError'));
    });
    await page.getByTestId('chat-mic').click();
    await expect(notice).toBeVisible();
    const denied = await notice.textContent();

    await page.evaluate(() => Object.defineProperty(window, 'isSecureContext', { value: false }));
    await page.getByTestId('chat-mic').click();
    await expect(notice).toContainText('HTTPS');
    expect(denied).not.toContain('HTTPS');
    expect(calls).toHaveLength(0);
  });

  // Focus is what raises a phone's keyboard, so it stands in for one here.
  test('speaking and sending raise no keyboard on a touch device', async ({ page }) => {
    const { prompts } = await openChat(page);
    const touch = await isTouch(page);
    await draft(page).focus();

    await record(page);
    await finish(page).click();
    await expect(draft(page)).toHaveValue('リリースして');
    if (touch) await expect(draft(page)).not.toBeFocused();
    else await expect(draft(page)).toBeFocused();

    await page.getByTestId('chat-composer').getByRole('button', { name: /^(送信|Send)/ }).click();
    await expect(draft(page)).toHaveValue('');
    expect(prompts).toHaveLength(1);
    await page.waitForTimeout(200);
    if (touch) await expect(draft(page)).not.toBeFocused();
    else await expect(draft(page)).toBeFocused();
  });

  test('one tap empties the draft, and one more brings it back', async ({ page }) => {
    await openChat(page);
    const clear = page.getByTestId('chat-clear');
    await expect(clear).toBeHidden();
    await draft(page).fill('言い間違えた長い文');
    const box = await clear.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);

    await clear.click();
    await expect(draft(page)).toHaveValue('');
    await clear.click();
    await expect(draft(page)).toHaveValue('言い間違えた長い文');

    await clear.click();
    await record(page);
    await finish(page).click();
    await expect(draft(page)).toHaveValue('リリースして');

    // Once sent, what was cleared before it is not offered again.
    await page.getByTestId('chat-composer').getByRole('button', { name: /^(送信|Send)/ }).click();
    await expect(draft(page)).toHaveValue('');
    await expect(clear).toBeHidden();
  });

  test('every control is big enough for a thumb', async ({ page }) => {
    await openChat(page);
    const mic = await page.getByTestId('chat-mic').boundingBox();
    expect(Math.min(mic?.width ?? 0, mic?.height ?? 0)).toBeGreaterThanOrEqual(44);
    await record(page, 200);
    for (const button of [cancel(page), finish(page)]) {
      const box = await button.boundingBox();
      expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
  });
});
