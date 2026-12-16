import { type Locator, type Page, expect, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, showConversation } from './fixtures';

const LONG =
  'Write the changelog, bump the version, and run every test on the two branches as they stand merged together, then report what failed and why';
const UNBROKEN = `/home/dev/${'averylongdirectoryname'.repeat(4)}/run`;
const LONG_NAME = 'mcp__plugin_context7_context7__authenticate_with_a_long_name';

let nextId = 0;
function call(name: string, input: Record<string, unknown>): ConversationMessage[] {
  const id = `m${nextId++}`;
  return [
    { id, role: 'assistant', content: '', toolUse: [{ id: `call-${id}`, name, input }] },
    { id: `${id}-r`, role: 'user', content: '', toolResult: [{ toolUseId: `call-${id}`, output: 'ok' }] },
  ];
}

async function openChat(page: Page, fontSize: number, messages: ConversationMessage[]) {
  await page.addInitScript(
    (size) => localStorage.setItem('hrdle-conversation-font-size', size),
    String(fontSize),
  );
  await bootApp(page, { withAgentPane: true });
  await page.getByTestId('action-chat').click();
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  await showConversation(page, messages);
  await expect(page.getByTestId('tool-row').last()).toBeVisible();
}

const row = (page: Page, text: string) => page.getByTestId('tool-row').filter({ hasText: text });

/** Lines of text an element is tall. */
const lines = (el: Locator) =>
  el.evaluate((e) => Math.round(e.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(e).lineHeight)));

test.describe('chat tool rows', () => {
  for (const fontSize of [11, 15, 24]) {
    test(`a summary wraps to three lines at most at ${fontSize}px`, async ({ page }) => {
      await openChat(page, fontSize, [
        ...call('Bash', { command: 'ls', description: LONG }),
        ...call('Bash', { command: UNBROKEN }),
        ...call(LONG_NAME, { query: 'release notes' }),
        ...call('Read', { file_path: '/home/dev/a.ts' }),
      ]);

      const long = row(page, 'Write the changelog');
      expect(await lines(long.getByTestId('tool-summary'))).toBeGreaterThan(1);
      expect(await lines(long.getByTestId('tool-summary'))).toBeLessThanOrEqual(3);
      expect(await lines(row(page, 'a.ts').getByTestId('tool-summary'))).toBe(1);

      for (const r of await page.getByTestId('tool-row').all()) {
        const box = await r.evaluate((button) => {
          const right = button.getBoundingClientRect().right;
          const name = button.querySelector('span > span') as HTMLElement;
          const firstLine = name.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(name).lineHeight) / 2;
          return {
            spill: Math.max(...[...button.querySelectorAll('*')].map((e) => e.getBoundingClientRect().right)) - right,
            iconOffsets: [...button.querySelectorAll('svg')].map((svg) => {
              const b = svg.getBoundingClientRect();
              return Math.abs(b.top + b.height / 2 - firstLine);
            }),
          };
        });
        expect(box.spill).toBeLessThanOrEqual(0);
        for (const offset of box.iconOffsets) expect(offset).toBeLessThanOrEqual(1);
      }
    });
  }

  test('opening a row shows the description whole', async ({ page }) => {
    await openChat(page, 24, call('Bash', { command: 'ls', description: LONG }));
    const summary = row(page, 'Write the changelog').getByTestId('tool-summary');
    const hidden = () => summary.evaluate((e) => e.scrollHeight - e.clientHeight);

    expect(await hidden()).toBeGreaterThan(0);
    await row(page, 'Write the changelog').click();
    expect(await hidden()).toBe(0);
    await expect(summary).toHaveText(LONG);
  });

  test('new rows follow at the end and leave a reader further up in place', async ({ page }) => {
    const history = Array.from({ length: 40 }, (_, i) =>
      call('Bash', { command: 'ls', description: `Step ${i}: ${LONG}` }),
    ).flat();
    await openChat(page, 24, history);
    const list = page.getByTestId('conversation-scroll');
    const fromEnd = () => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    await expect.poll(fromEnd).toBeLessThan(2);

    await showConversation(page, call('Bash', { command: 'ls', description: `Followed: ${LONG}` }), 'conversation-update');
    await expect(row(page, 'Followed:')).toBeInViewport();
    await expect.poll(fromEnd).toBeLessThan(2);

    await list.hover();
    await page.mouse.wheel(0, -1500);
    await page.waitForTimeout(400);
    const reading = await page.getByTestId('tool-row').evaluateAll((els) => {
      const el = els.find((e) => e.getBoundingClientRect().top > 150);
      return { text: el?.textContent ?? '', top: el?.getBoundingClientRect().top ?? 0 };
    });
    expect(reading.text).toContain('Step');

    await showConversation(page, call('Bash', { command: 'ls', description: `Unseen: ${LONG}` }), 'conversation-update');
    // Past the moment a deferred follow would catch up.
    await page.waitForTimeout(1600);
    const after = await row(page, reading.text.replace(/^Bash/, '').slice(0, 9)).first().boundingBox();
    expect(Math.abs((after?.y ?? 0) - reading.top)).toBeLessThanOrEqual(1);
  });
});
