import { expect, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

/** The button above the composer that opens what the agent runs in the background. */

const SIZES = [undefined, { width: 344, height: 882 }, { width: 844, height: 390 }];
const TASKS = [
  ['a short count', ['2 background tasks']],
  ['a long list', ['2 background tasks', '3 local agents', '1 remote agent', '4 monitors', '2 more shells']],
] as const;

for (const size of SIZES)
  for (const [name, background] of TASKS)
    test(`it is a finger high, on one line and apart from the field, with ${name}${size ? ` at ${size.width}x${size.height}` : ''}`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
      if (size) await page.setViewportSize(size);
      const at = '2026-01-01T00:00:00.000Z';
      await bootApp(page, {
        sessions: [{
          id: 'demo', name: 'demo', instanceId: 'demo-1', createdAt: at, lastAccessedAt: at, state: 'idle',
          currentPath: '/home/dev/project', agent: 'claude', agentSessionId: 'sess-1',
          blocks: [{
            blockId: '%1', isActive: true, agent: 'claude', agentSessionId: 'sess-1',
            currentCommand: 'claude', currentPath: '/home/dev/project', background,
          }],
        }],
      });
      const sent: string[] = [];
      await page.route('**/blocks/**/question', (r) => r.fulfill({ json: { status: 'not-blocked' } }));
      await page.route('**/blocks/**/panel', (r) => r.fulfill({ json: { panel: null } }));
      await page.route('**/blocks/**/prompt', (r) => {
        sent.push(r.request().postData() ?? '');
        return r.fulfill({ json: {} });
      });
      await openChatView(page);
      const chip = page.getByTestId('chat-background');
      await expect(chip).toBeVisible();
      const box = (await chip.boundingBox())!;
      const field = (await page.getByTestId('chat-composer').locator('textarea').boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeLessThan(60);
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      expect(field.y - (box.y + box.height)).toBeGreaterThanOrEqual(6);
      // Its edge presses as well as its middle.
      await chip.click({ position: { x: box.width / 2, y: box.height - 3 } });
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]).toContain('/tasks');
    });
