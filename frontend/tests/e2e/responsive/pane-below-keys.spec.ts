import { expect, type Page, test } from '@playwright/test';
import { bootApp } from './fixtures';

/** The buttons under the keys of a phone's keyboard for a pane: the plus and the microphone, as under the chat's. */

test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const plus = (page: Page) => page.getByRole('button', { name: '画像を添付' });
const mic = (page: Page) => page.getByTestId('chat-mic');
const bar = (page: Page) => page.getByTestId('voice-bar');
const os = (page: Page) => kb(page).getByRole('button', { name: 'OS のキーボード' });
const box = async (l: ReturnType<typeof mic>) => {
  const b = await l.boundingBox();
  if (!b) throw new Error('not laid out');
  return { ...b, bottom: b.y + b.height, right: b.x + b.width };
};

async function open(page: Page, stt = { status: 200, body: { text: 'テストを流して' } as unknown }) {
  const sent: string[] = [];
  const session = {
    id: 'demo', name: 'demo', instanceId: 'demo-1', state: 'idle', theme: 'default',
    createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z', currentPath: '/home/dev/project',
    blocks: [{ blockId: '%1', isActive: true, currentCommand: 'claude', currentPath: '/home/dev/project', agent: 'claude', agentSessionId: 'sess-1' }],
  };
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
  });
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session] }));
    ws.send(JSON.stringify({ type: 'ready' }));
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'subscribe') {
        ws.send(JSON.stringify({ type: 'subscribed', sessionId: 'demo' }));
        ws.send(JSON.stringify({ type: 'layout', sessionId: 'demo', layout: { type: 'leaf', x: 0, y: 0, width: 100, height: 30, blockId: 1 }, zoomedPaneId: null, coverApplied: true }));
      } else if (msg.type === 'input') sent.push(Buffer.from(msg.data, 'base64').toString());
      else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
    });
  });
  await bootApp(page, { sessions: [session], ownsWebSocket: true });
  await page.route('**/api/glasses/stt?**', (route) => route.fulfill({ status: stt.status, contentType: 'application/json', body: JSON.stringify(stt.body) }));
  await page.route('**/api/images', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ path: '/up/a.png' }) }));
  if (test.info().project.name === 'responsive-mobile') await page.getByRole('button', { name: 'キーボードを表示' }).click();
  await expect(kb(page)).toBeVisible();
  await page.waitForTimeout(400);
  return sent;
}

test.describe('on a phone', () => {
  test.skip(() => test.info().project.name !== 'responsive-mobile', 'where the keyboard is under the pane');

  test('the plus and the microphone are in the corners under the keys', async ({ page }, info) => {
    await open(page);
    const [p, m, k] = await Promise.all([plus(page), mic(page), os(page)].map(box));
    for (const b of [p, m]) {
      expect(b.y).toBeGreaterThan(k.bottom - 1);
      expect(b.bottom).toBeLessThanOrEqual(page.viewportSize()?.height ?? 0);
      expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
    }
    expect(p.right).toBeLessThan(m.x);
    await expect(kb(page).getByRole('button', { name: '+ 画像' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('pane.png') });
  });

  test('the plus attaches an image', async ({ page }) => {
    const sent = await open(page);
    const chooser = page.waitForEvent('filechooser');
    await plus(page).tap();
    await (await chooser).setFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('x') });
    await expect.poll(() => sent.join('')).toBe('\x1b[200~/up/a.png\x1b[201~ ');
    await expect(kb(page)).toBeVisible();
  });

  test('what is said goes to the pane without Enter, and the keys stay where they are', async ({ page }, info) => {
    const sent = await open(page);
    const before = await box(os(page));
    await mic(page).tap();
    await expect(bar(page).getByRole('button')).toHaveCount(2);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: info.outputPath('recording.png') });
    expect((await box(os(page))).y).toBe(before.y);
    await bar(page).getByRole('button').last().tap();
    await expect.poll(() => sent.join('')).toBe('\x1b[200~テストを流して\x1b[201~');
    await expect(mic(page)).toBeVisible();
    expect((await box(os(page))).y).toBe(before.y);
  });

  test('called off, nothing is sent', async ({ page }) => {
    const sent = await open(page);
    await mic(page).tap();
    await expect(bar(page).getByRole('button')).toHaveCount(2);
    await page.waitForTimeout(800);
    await bar(page).getByRole('button').first().tap();
    await expect(mic(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(sent).toEqual([]);
  });

  test('why it failed is said over the keys', async ({ page }, info) => {
    const sent = await open(page, { status: 500, body: {} });
    await mic(page).tap();
    await expect(bar(page).getByRole('button')).toHaveCount(2);
    await page.waitForTimeout(1200);
    await bar(page).getByRole('button').last().tap();
    await expect(page.getByTestId('voice-notice')).toContainText('音声を文字にできませんでした');
    await page.screenshot({ path: info.outputPath('failed.png') });
    expect(sent).toEqual([]);
  });
});

test('a docked keyboard keeps its image chip and its place', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-tablet', 'where the keyboard is docked');
  await open(page);
  await expect(kb(page).getByRole('button', { name: '+ 画像' })).toBeVisible();
  await expect(plus(page)).toHaveCount(0);
});
