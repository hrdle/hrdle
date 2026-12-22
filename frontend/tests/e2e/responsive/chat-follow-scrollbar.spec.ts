import { expect, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, openChatView, showConversation } from './fixtures';

// A headless browser draws no scrollbar otherwise, and this is about holding one.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const turns = (n: number, name: string) =>
  Array.from({ length: n }, (_, i) => ({
    id: `${name}${i}`,
    role: i % 2 ? 'assistant' : 'user',
    timestamp: '2026-01-01T00:00:00.000Z',
    content: `${name} ${i} ${'words '.repeat(30)}`,
  })) as ConversationMessage[];

test('dragging the scrollbar up stops a chat following its end, and down starts it again', async ({ page }) => {
  test.skip(test.info().project.name !== 'responsive-pc', 'a mouse only');
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page, { withAgentPane: true });
  await openChatView(page);
  await showConversation(page, turns(60, 'turn'));
  const list = page.getByTestId('conversation-scroll');
  const news = page.getByRole('button', { name: '新着メッセージ' });
  const fromEnd = () => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await expect.poll(fromEnd).toBeLessThan(2);
  const box = await list.boundingBox();
  if (!box) throw new Error('no list');
  expect(await list.evaluate((el) => el.offsetWidth - el.clientWidth)).toBeGreaterThan(4);
  const x = box.x + box.width - 5;
  // The thumb is at the bottom, above the bar's own arrow if it has one.
  const y = box.y + box.height - 30;

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 60, { steps: 4 });
  // Held still, longer than a fling lasts: a reply does not carry it off.
  await page.waitForTimeout(1400);
  const held = await list.evaluate((el) => el.scrollTop);
  await showConversation(page, turns(4, 'reply'), 'conversation-update');
  await expect(news).toHaveCount(1);
  expect(Math.abs((await list.evaluate((el) => el.scrollTop)) - held)).toBeLessThanOrEqual(2);

  await page.mouse.move(x, box.y + box.height + 80, { steps: 4 });
  await page.mouse.up();
  await page.mouse.move(box.x + 100, box.y + 100);
  await expect.poll(fromEnd).toBeLessThan(2);
  await showConversation(page, turns(4, 'second'), 'conversation-update');
  await expect(page.getByText('second 3')).toBeInViewport();
  await expect(news).toHaveCount(0);
});
