import { expect, type Page, test } from '@playwright/test';
import { NOTIFICATION_NAVIGATION_EVENT, type NotificationTarget } from '../../../src/utils/notificationNavigation';
import { answerSubscribe, bootApp, pressInListHeader } from './fixtures';

/**
 * What opens a session from outside the session list: a notification, the main
 * being switched on, and a workspace link. Each has to add the session, bring
 * it to the front, move the layout to it and put the list away; what else each
 * one does is checked beside it.
 */

const at = '2026-01-01T00:00:00.000Z';
const block = (n: number, isActive: boolean) => ({ blockId: `%${n}`, isActive, currentCommand: 'zsh', currentPath: '/home/dev/project' });
const session = (id: string, blocks: object[], more: object = {}) => ({
  id, name: id, instanceId: `${id}-1`, createdAt: at, lastAccessedAt: at, state: 'idle', currentPath: '/home/dev/project', blocks, ...more,
});

const SESSIONS = [
  session('demo', [block(1, true)]),
  session('notes', [block(2, true), block(3, false)], { agent: 'claude', ccSessionId: 'conversation-notes' }),
];
const MAIN = session('home', [block(4, true)], { main: true });
const PANES: Record<string, number[]> = { demo: [1], notes: [2, 3], home: [4] };

interface Heard {
  subscribed: string[];
  focused: string[];
}

async function boot(page: Page, sessions: object[] = SESSIONS): Promise<Heard> {
  const heard: Heard = { subscribed: [], focused: [] };
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await page.routeWebSocket('**/ws/**', (ws) => {
    const send = (message: object) => ws.send(JSON.stringify(message));
    send({ type: 'sessions-updated', sessions });
    send({ type: 'ready' });
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'ping') send({ type: 'pong', timestamp: msg.timestamp });
      if (msg.type === 'select-block') heard.focused.push(msg.blockId);
      if (msg.type !== 'subscribe') return;
      heard.subscribed.push(msg.sessionId);
      const panes = PANES[msg.sessionId] ?? [];
      answerSubscribe(ws, msg, panes.map((n) => `%${n}`));
      const width = Math.floor(80 / panes.length);
      const leaves = panes.map((blockId, i) => ({ type: 'leaf', x: i * width, y: 0, width: width - 1, height: 24, blockId }));
      send({
        type: 'layout',
        sessionId: msg.sessionId,
        layout: leaves.length === 1 ? leaves[0] : { type: 'horizontal', x: 0, y: 0, width: 80, height: 24, children: leaves },
        zoomedPaneId: null,
      });
    });
  });
  await bootApp(page, { sessions, ownsWebSocket: true });
  await expect.poll(() => heard.subscribed.at(-1)).toBe('demo');
  return heard;
}

const dispatch = (page: Page, type: string, detail: object) =>
  page.evaluate(({ type, detail }) => void window.dispatchEvent(new CustomEvent(type, { detail })), { type, detail });
const notify = (page: Page, target: NotificationTarget) => dispatch(page, NOTIFICATION_NAVIGATION_EVENT, target);
const openMain = (page: Page, workspaceId: string) => dispatch(page, 'hrdle-open-main', { workspaceId });
const openWorkspace = (page: Page, workspaceId: string, blockId?: string) =>
  dispatch(page, 'hrdle-open-workspace', { workspaceId, blockId });

const saved = (page: Page) =>
  page.evaluate(() => ({
    active: localStorage.getItem('hrdle-last-session-id'),
    open: JSON.parse(localStorage.getItem('hrdle-open-sessions') ?? '[]') as string[],
  }));

async function expectInFront(page: Page, heard: Heard, id: string, open = ['local:demo', `local:${id}`]) {
  await expect.poll(() => heard.subscribed.at(-1)).toBe(id);
  await expect.poll(() => saved(page)).toEqual({ active: `local:${id}`, open });
}

const isPhone = () => test.info().project.name === 'responsive-mobile';
const list = (page: Page) => page.getByRole('button', { name: 'セッション', exact: true });
const settings = (page: Page) => page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '設定' }) });

async function openList(page: Page) {
  await page.locator('[data-onboarding="session-list"]').first().click();
  await expect(list(page)).toBeVisible();
}

test('a pressed notification opens its session, found by the conversation it names', async ({ page }) => {
  const heard = await boot(page);
  await notify(page, { sessionId: 'conversation-notes' });
  await expectInFront(page, heard, 'notes');
});

test('a notification opened as a new window goes to its session and leaves the address clean', async ({ page }) => {
  const heard = await boot(page);
  await page.goto('/?notify-session=notes');
  await expect.poll(() => heard.subscribed.at(-1)).toBe('notes');
  await expect.poll(async () => (await saved(page)).active).toBe('local:notes');
  expect(new URL(page.url()).search).toBe('');
});

test('the main opens, and Settings closes behind it', async ({ page }) => {
  const heard = await boot(page, [...SESSIONS, MAIN]);
  await openList(page);
  await pressInListHeader(page, '設定');
  await expect(settings(page)).toBeVisible();
  await openMain(page, 'home');
  await expectInFront(page, heard, 'home');
  await expect(settings(page)).toHaveCount(0);
});

test('the main opens before the list has it', async ({ page }) => {
  const heard = await boot(page);
  await openMain(page, 'home');
  await expectInFront(page, heard, 'home');
});

test('a workspace link opens its session and focuses the block it names', async ({ page }) => {
  const heard = await boot(page);
  await openWorkspace(page, 'notes', '%3');
  await expectInFront(page, heard, 'notes');
  await expect.poll(() => heard.focused.at(-1)).toBe('%3');
});

test('a workspace link that names no block asks for no focus', async ({ page }) => {
  const heard = await boot(page);
  await openWorkspace(page, 'notes');
  await expectInFront(page, heard, 'notes');
  expect(heard.focused).not.toContain('%3');
});

test('a session already open is brought forward, not opened twice', async ({ page }) => {
  const heard = await boot(page);
  await openWorkspace(page, 'notes');
  await expectInFront(page, heard, 'notes');
  await notify(page, { sessionId: 'demo' });
  await expectInFront(page, heard, 'demo', ['local:demo', 'local:notes']);
  await openWorkspace(page, 'notes');
  await expectInFront(page, heard, 'notes');
});

for (const [name, open] of [
  ['a notification', (page: Page) => notify(page, { sessionId: 'home' })],
  ['the main', (page: Page) => openMain(page, 'home')],
  ['a workspace link', (page: Page) => openWorkspace(page, 'home')],
] as const)
  test(`${name} puts the phone's session list away`, async ({ page }) => {
    test.skip(!isPhone(), 'only the phone lists its sessions on a screen of the app');
    const heard = await boot(page, [...SESSIONS, MAIN]);
    await openList(page);
    await open(page);
    await expectInFront(page, heard, 'home');
    await expect(list(page)).toHaveCount(0);
  });
