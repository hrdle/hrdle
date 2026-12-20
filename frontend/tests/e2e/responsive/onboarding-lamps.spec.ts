import { expect, test } from '@playwright/test';
import { bootApp } from './fixtures';

// The lamps tour reaches whoever has finished the older tours, on the list or
// the board, and is not marked done until its lamp step has been shown.

const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const block = (n: number) => `block:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const win = (n: number) => `window:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = { createdAt: ago(600), lastAccessedAt: ago(1), state: 'idle' };
const SESSIONS = [
  { ...base, id: 'b', name: 'マイクボタンのリリース', currentPath: '/home/dev/b', agent: 'claude', indicatorState: 'waiting_input', waitingToolName: 'Bash',
    blocks: [{ blockId: block(5), windowId: win(3), isActive: true, agent: 'claude', indicatorState: 'waiting_input', statusSince: ago(3), asking: 'git push を実行してよいですか？' }] },
  { ...base, id: 'c', name: '鳥居の場面を本番展開', currentPath: '/home/dev/c', agent: 'codex',
    blocks: [{ blockId: block(7), windowId: win(5), isActive: true, agent: 'codex', indicatorState: 'completed', unseen: true, recap: '本番リリースが完了しました', recapAt: ago(10) }] },
  { ...base, id: 'e', name: 'glass-news', currentPath: '/home/dev/e', agent: 'opencode',
    blocks: [{ blockId: block(10), windowId: win(9), isActive: true, agent: 'opencode', indicatorState: 'processing' }] },
];

test('the lamps tour points at the first row of the board', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page, { sessions: SESSIONS });
  await page.addInitScript(() => {
    localStorage.removeItem('hrdle-onboarding-lamps-completed');
    localStorage.setItem('hrdle-workspace-board', '1');
  });
  await page.reload();
  await page.locator('[data-onboarding="session-list"]').first().click();
  await expect(page.getByText('ランプの見方')).toBeVisible({ timeout: 6000 });
});

test('with no row to point at, the lamps tour waits and is not marked done', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await bootApp(page, { sessions: [] });
  await page.addInitScript(() => localStorage.removeItem('hrdle-onboarding-lamps-completed'));
  await page.reload();
  await page.locator('[data-onboarding="session-list"]').first().click();
  await page.waitForTimeout(5000);
  await expect(page.getByText('テーマ', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('hrdle-onboarding-lamps-completed'))).toBeNull();
});
