import { expect, test } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { bootApp, showConversation } from './fixtures';

const at = '2026-01-01T00:00:00.000Z';
const base = { createdAt: at, lastAccessedAt: at, state: 'idle' };
const pane = (blockId: string, indicatorState: string, extra: object = {}) => ({
  blockId,
  isActive: true,
  agent: 'claude',
  indicatorState,
  ...extra,
});

const SESSIONS = [
  {
    ...base,
    id: 'demo',
    name: 'demo',
    currentPath: '/home/dev/project',
    agent: 'claude',
    agentSessionId: 'sess-1',
    blocks: [pane('%1', 'completed', { agentSessionId: 'sess-1', currentCommand: 'claude' })],
  },
  { ...base, id: 'blog', name: 'blog', currentPath: '/home/dev/blog', agent: 'claude', blocks: [pane('%2', 'processing')] },
  { ...base, id: 'deploy', name: 'deploy', currentPath: '/home/dev/site', agent: 'claude', blocks: [pane('%3', 'waiting_input')] },
  { ...base, state: 'lost', id: 'old', name: 'old', currentPath: '/home/dev/old', agent: 'claude', blocks: [pane('%4', 'completed')] },
];

const REPORT: ConversationMessage[] = [
  {
    id: 'a1',
    role: 'assistant',
    timestamp: at,
    content: '[blog](/?workspace=blog) is working, [deploy](/?workspace=deploy) waits on you, [gone](/?workspace=gone) is not listed and [old](/?workspace=old) was closed.',
  },
] as ConversationMessage[];

test('a workspace link in the chat carries its session lamp', async ({ page }) => {
  await bootApp(page, { sessions: SESSIONS });
  await page.getByTestId('action-chat').first().click({ timeout: 3000 }).catch(() => {});
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  await showConversation(page, REPORT);

  const chips = page.getByTestId('chat-workspace-chip');
  await expect(chips).toHaveCount(4);
  await expect(chips.filter({ hasText: 'blog' })).toHaveAttribute('data-group', 'working');
  await expect(chips.filter({ hasText: 'blog' }).locator('[data-lamp="working"]')).toHaveCount(1);
  await expect(chips.filter({ hasText: 'deploy' })).toHaveAttribute('data-group', 'needsYou');
  // A session the list does not hold gets no lamp: a dark one would say idle.
  await expect(chips.filter({ hasText: 'gone' }).locator('[data-lamp]')).toHaveCount(0);
  // Nor does a closed one, which the list keeps as lost.
  await expect(chips.filter({ hasText: 'old' }).locator('[data-lamp]')).toHaveCount(0);
});
