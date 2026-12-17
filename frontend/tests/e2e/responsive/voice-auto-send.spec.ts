import { type Page, expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

/**
 * A dictation that ends and sends itself. The microphone is one the spec can
 * speak into: a quiet hiss that is always there, and a louder one switched on
 * and off. What is under test is when the prompt goes out and, mostly, when it
 * must not.
 */

interface Server {
  prompts: string[];
  answers: string[];
  transcript: { status: number; text: string };
  /** Held back until it is called, when set. */
  hold?: Promise<void>;
  question: object;
  panel: { lines: string[] } | null;
}

async function openChat(page: Page, setting: object | null = { enabled: true, silenceMs: 1500 }) {
  const server: Server = {
    prompts: [],
    answers: [],
    transcript: { status: 200, text: 'テストを実行して' },
    question: { status: 'not-blocked' },
    panel: null,
  };
  await page.addInitScript((saved) => {
    localStorage.setItem('hrdle-language', 'ja');
    if (saved) localStorage.setItem('hrdle-voice-auto-send', JSON.stringify(saved));
    const mic = { tracks: [] as MediaStreamTrack[], speak: (_: boolean) => {} };
    Object.assign(window, { __mic: mic });
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const out = context.createMediaStreamDestination();
      const hiss = context.createBufferSource();
      hiss.buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
      hiss.buffer.getChannelData(0).forEach((_, i, data) => {
        data[i] = Math.random() * 2 - 1;
      });
      hiss.loop = true;
      const gain = context.createGain();
      gain.gain.value = 0.002;
      hiss.connect(gain).connect(out);
      hiss.start();
      mic.speak = (on) => {
        gain.gain.value = on ? 0.3 : 0.002;
      };
      mic.tracks.push(...out.stream.getTracks());
      return out.stream;
    };
  }, setting);
  await bootApp(page, { withAgentPane: true });
  await page.route('**/api/glasses/stt?**', async (route) => {
    await server.hold;
    const { status, text } = server.transcript;
    await route.fulfill({ status, json: { text } });
  });
  await page.route('**/blocks/**/prompt', async (route) => {
    server.prompts.push(route.request().postDataJSON().text);
    await route.fulfill({ json: {} });
  });
  await page.route('**/blocks/**/answer', async (route) => {
    server.answers.push(route.request().postData() ?? '');
    await route.fulfill({ json: {} });
  });
  await page.route('**/blocks/**/question', (route) => route.fulfill({ json: server.question }));
  await page.route('**/blocks/**/panel', (route) => route.fulfill({ json: { panel: server.panel } }));
  await page.getByTestId('action-chat').click();
  await expect(page.getByTestId('chat-mic')).toBeVisible();
  return server;
}

const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const bar = (page: Page) => page.getByTestId('auto-send-bar');
const ending = (page: Page) => page.getByTestId('voice-ending');
const mic = (page: Page) => page.getByTestId('chat-mic');
const speak = (page: Page, on: boolean) =>
  page.evaluate((v) => (window as unknown as { __mic: { speak(on: boolean): void } }).__mic.speak(v), on);
const micStates = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __mic: { tracks: MediaStreamTrack[] } }).__mic.tracks.map((t) => t.readyState),
  );

/** Tap the microphone, say something, and fall silent. */
async function say(page: Page, ms = 900) {
  await mic(page).click();
  await expect(ending(page)).toHaveAttribute('data-phase', 'waiting');
  await page.waitForTimeout(500);
  await speak(page, true);
  await expect(ending(page)).toBeHidden();
  await page.waitForTimeout(ms);
  await speak(page, false);
}

test.describe('dictation that sends itself', () => {
  test('one tap, then words, then silence: sent once, with no keyboard raised', async ({ page }) => {
    const server = await openChat(page);
    await draft(page).focus();
    await say(page);
    await expect(ending(page)).toHaveAttribute('data-phase', 'quiet');
    await expect(bar(page)).toBeVisible();
    expect(await micStates(page)).toEqual(['ended']);
    await expect(draft(page)).toHaveValue('テストを実行して');
    expect(server.prompts).toEqual([]);

    await expect(draft(page)).toHaveValue('');
    await expect(mic(page)).toBeVisible();
    await page.waitForTimeout(2000);
    expect(server.prompts).toEqual(['テストを実行して']);
    const touch = await page.evaluate(
      () => navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches,
    );
    if (touch) await expect(draft(page)).not.toBeFocused();
  });

  test('off by default: silence neither ends nor sends anything', async ({ page }) => {
    const server = await openChat(page, null);
    await mic(page).click();
    await expect(page.getByTestId('voice-bar').getByRole('button')).toHaveCount(2);
    await speak(page, true);
    await page.waitForTimeout(600);
    await speak(page, false);
    await page.waitForTimeout(3000);
    await expect(ending(page)).toHaveCount(0);
    expect(await micStates(page)).toEqual(['live']);
    await page.getByTestId('voice-bar').getByRole('button').last().click();
    await expect(draft(page)).toHaveValue('テストを実行して');
    await page.waitForTimeout(2000);
    expect(server.prompts).toEqual([]);
  });

  test('a pause shorter than the silence starts the count over', async ({ page }) => {
    const server = await openChat(page, { enabled: true, silenceMs: 3000 });
    await say(page);
    await expect(ending(page)).toHaveAttribute('data-phase', 'quiet');
    await page.waitForTimeout(1000);
    await speak(page, true);
    await expect(ending(page)).toBeHidden();
    await page.waitForTimeout(500);
    expect(await micStates(page)).toEqual(['live']);
    await speak(page, false);
    await expect(bar(page)).toBeVisible();
    expect(server.prompts).toEqual([]);
  });

  test('stopped by hand, it only writes the words down', async ({ page }) => {
    const server = await openChat(page);
    await say(page);
    await page.getByTestId('voice-bar').getByRole('button').last().click();
    await expect(draft(page)).toHaveValue('テストを実行して');
    await expect(bar(page)).toHaveCount(0);
    await page.waitForTimeout(2500);
    expect(server.prompts).toEqual([]);
  });

  // The send button comes back where the bar was. A tap meant to stop must not land on it.
  test('touching anything in the grace stops it and leaves the words to edit', async ({ page }) => {
    const server = await openChat(page);
    for (const where of ['send', 'draft', 'chat'] as const) {
      await draft(page).fill('');
      const send = await page.getByTestId('chat-composer').getByRole('button', { name: '送信', exact: true }).boundingBox();
      await say(page);
      await expect(bar(page)).toBeVisible();
      const text = await draft(page).boundingBox();
      if (!send || !text) throw new Error('not drawn');
      const [x, y] =
        where === 'send'
          ? [send.x + send.width / 2, send.y + send.height / 2]
          : where === 'draft'
            ? [text.x + 40, text.y + text.height / 2]
            : [text.x + 40, text.y - 120];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.waitForTimeout(120);
      await page.mouse.up();
      await expect(bar(page)).toHaveText('送信をやめました');
      await expect(bar(page)).toHaveCount(0);
      await page.waitForTimeout(1800);
      await expect(draft(page)).toHaveValue('テストを実行して');
      expect(server.prompts).toEqual([]);
      if (where === 'draft') await expect(draft(page)).toBeFocused();
    }
  });

  test('touching anything while it is written down stops it', async ({ page }) => {
    const server = await openChat(page);
    let release = () => {};
    server.hold = new Promise((resolve) => {
      release = resolve;
    });
    await say(page);
    await expect(page.getByTestId('voice-bar')).toContainText('文字にしています');
    const text = await draft(page).boundingBox();
    if (!text) throw new Error('not drawn');
    await page.mouse.click(text.x + 40, text.y - 120);
    release();
    await expect(draft(page)).toHaveValue('テストを実行して');
    await page.waitForTimeout(2000);
    expect(server.prompts).toEqual([]);
  });

  test('reaching for the draft while speaking leaves the rest to the person', async ({ page }) => {
    const server = await openChat(page);
    await say(page);
    await draft(page).click();
    await expect(ending(page)).toHaveCount(0);
    await page.waitForTimeout(2500);
    expect(await micStates(page)).toEqual(['live']);
    expect(server.prompts).toEqual([]);
  });

  test('leaving the page stops it', async ({ page }) => {
    const server = await openChat(page);
    await say(page);
    await expect(bar(page)).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(2000);
    await expect(draft(page)).toHaveValue('テストを実行して');
    expect(server.prompts).toEqual([]);
  });

  test('an empty or failed transcription sends nothing and keeps the draft', async ({ page }) => {
    const server = await openChat(page);
    for (const transcript of [{ status: 200, text: '' }, { status: 502, text: '' }]) {
      server.transcript = transcript;
      await draft(page).fill('書きかけ');
      await say(page);
      await expect(page.getByTestId('voice-notice')).toBeVisible();
      await page.waitForTimeout(1800);
      await expect(draft(page)).toHaveValue('書きかけ');
      expect(server.prompts).toEqual([]);
    }
  });

  test('nothing goes to an agent that asks something, or has a picker open', async ({ page }) => {
    const server = await openChat(page);
    const approval = {
      status: 'question',
      question: {
        questionId: 'q1',
        kind: 'permission',
        question: 'Do you want to proceed?',
        multiSelect: false,
        options: [{ index: 0, label: 'Yes' }, { index: 1, label: 'No', freeText: true, textOptional: true }],
      },
    };
    for (const state of [
      { question: approval, panel: null },
      { question: { status: 'none' }, panel: null },
      { question: { status: 'not-blocked' }, panel: { lines: ['Select model'] } },
    ]) {
      Object.assign(server, state);
      await draft(page).fill('');
      await say(page);
      await expect(page.getByTestId('auto-send-refused')).toBeVisible();
      await expect(draft(page)).toHaveValue('テストを実行して');
      expect(server.prompts).toEqual([]);
      expect(server.answers).toEqual([]);
    }
  });

  test('the bar changes nothing about where the draft stands', async ({ page }) => {
    await openChat(page);
    await mic(page).click();
    await expect(ending(page)).toBeVisible();
    const recording = await draft(page).boundingBox();
    await speak(page, true);
    await page.waitForTimeout(700);
    await speak(page, false);
    await expect(bar(page)).toBeVisible();
    expect((await draft(page).boundingBox())?.y).toBeCloseTo(recording?.y ?? 0, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
});
