import { expect, type Page, test } from '@playwright/test';
import { answerSubscribe, bootApp } from './fixtures';

/** Bringing back a session whose workspace is gone: the main's card, and another server's from the history. */

const at = '2026-01-01T00:00:00.000Z';
const session = (id: string, more: object = {}) => ({
  id, name: id, instanceId: `${id}-1`, createdAt: at, lastAccessedAt: at, state: 'idle', currentPath: '/home/dev/project',
  blocks: [{ blockId: '%1', isActive: true, currentCommand: 'zsh', currentPath: '/home/dev/project' }], ...more,
});
const lost = (id: string, more: object = {}) =>
  session(id, { state: 'lost', agent: 'claude', ccSessionId: 'conversation-closed', blocks: undefined, ...more });

const isPhone = () => test.info().project.name === 'responsive-mobile';
const SIDEWAYS = { width: 851, height: 393 };

/** Shaped as a real peer's id is: under any other, the app reads the session as its own server's. */
const PEER = 'p_1a';

interface Seen {
  /** The sessions a terminal connected to, as `server id`. */
  subscribed: string[];
  /** What was asked of a server to change something, as `METHOD host path`, and its body. */
  asked: { what: string; body: unknown }[];
}

async function boot(page: Page, sessions: object[], peerSessions?: object[]): Promise<Seen> {
  const seen: Seen = { subscribed: [], asked: [] };
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await page.routeWebSocket('**/ws/**', (ws) => {
    const send = (message: object) => ws.send(JSON.stringify(message));
    const ofPeer = ws.url().includes('mac-mini');
    send({ type: 'sessions-updated', sessions: ofPeer ? peerSessions : sessions });
    send({ type: 'ready' });
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'ping') send({ type: 'pong', timestamp: msg.timestamp });
      if (msg.type !== 'subscribe') return;
      seen.subscribed.push(`${ofPeer ? 'mac' : 'own'} ${msg.sessionId}`);
      answerSubscribe(ws, msg, ['%1']);
      const layout = { type: 'leaf', x: 0, y: 0, width: 80, height: 24, blockId: '%1' };
      send({ type: 'layout', sessionId: msg.sessionId, layout, zoomedPaneId: null });
    });
  });
  await bootApp(page, { sessions, peerSessions, ownsWebSocket: true });
  await expect.poll(() => seen.subscribed.at(-1)).toBe('own demo');
  if (peerSessions) {
    const peers = [
      { id: 'local', nickname: 'here', url: '', status: 'online' },
      { id: PEER, nickname: 'mac-mini', url: 'https://mac-mini.example.ts.net:5924', color: '#a855f7', status: 'online' },
    ];
    await page.route(/\/api\/peers$/, (route) => route.fulfill({ json: { peers } }));
    seen.subscribed.length = 0;
    await page.reload();
    await expect.poll(() => seen.subscribed.at(-1)).toBe('own demo');
  }

  await page.route(/\/api\/(sessions(\/closed)?|conversations\/conversation-closed\/resume)$/, (route) => {
    const request = route.request();
    const { host, pathname } = new URL(request.url());
    if (request.method() === 'GET') return route.fallback();
    const server = host.startsWith('mac-mini') ? 'mac' : 'own';
    seen.asked.push({ what: `${request.method()} ${server} ${pathname}`, body: request.postDataJSON() });
    if (request.method() === 'DELETE') return route.fulfill({ json: { success: true } });
    return route.fulfill({
      json: pathname.endsWith('/resume') ? { sessionId: 'back', name: 'back' } : session('back', { blocks: undefined }),
    });
  });
  return seen;
}

const active = (page: Page) => page.evaluate(() => localStorage.getItem('hrdle-last-session-id'));

async function openList(page: Page) {
  await page.locator('[data-onboarding="session-list"]').first().click();
  await expect(page.getByRole('button', { name: 'セッション', exact: true })).toBeVisible();
}

const RESUMED = {
  what: 'POST own /api/conversations/conversation-closed/resume',
  body: { projectPath: '/home/dev/project', agent: 'claude' },
};

for (const held of ['upright', 'sideways'] as const)
  test.describe(`the main's card once it is lost, held ${held}`, () => {
    test.beforeEach(async ({ page }) => {
      test.skip(held === 'sideways' && !isPhone(), 'only a phone is turned');
      if (held === 'sideways') await page.setViewportSize(SIDEWAYS);
    });

    const card = (page: Page) => page.locator('[data-onboarding="main-card"]');

    test('Resume brings its conversation back and opens it', async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed', { main: true })]);
      await openList(page);
      await card(page).getByRole('button', { name: '再開', exact: true }).click();
      await expect.poll(() => seen.asked).toEqual([RESUMED]);
      await expect.poll(() => seen.subscribed.at(-1)).toBe('own back');
      await expect(card(page)).toHaveCount(0);
    });

    test('Delete takes it off the list once that is confirmed', async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed', { main: true })]);
      await openList(page);
      await card(page).getByRole('button', { name: '削除', exact: true }).click();
      const confirm = page.getByRole('alertdialog').filter({ hasText: 'を削除しますか？' });
      await expect(confirm).toBeVisible();
      expect(seen.asked).toEqual([]);
      await confirm.getByRole('button', { name: '削除', exact: true }).click();
      await expect.poll(() => seen.asked.map((a) => a.what)).toEqual(['DELETE own /api/sessions/closed']);
      await expect(card(page)).toHaveCount(0);
    });
  });

for (const held of ['upright', 'sideways'] as const)
  test.describe(`another server's lost session, opened from a phone's history, held ${held}`, () => {
    test.beforeEach(async ({ page }) => {
      test.skip(!isPhone(), 'only the phone resumes what the history opens');
      if (held === 'sideways') await page.setViewportSize(SIDEWAYS);
    });

    async function openFromHistory(page: Page) {
      const project = { dirName: 'project', projectPath: '/home/dev/project', projectName: 'project', sessionCount: 1, latestModified: at, peerId: PEER };
      await page.route('**/api/peers/projects', (route) => route.fulfill({ json: { projects: [project] } }));
      await page.route(`**/api/peers/${PEER}/projects/project/conversations`, (route) =>
        route.fulfill({ json: { conversations: [{ sessionId: 'conversation-closed', projectPath: '/home/dev/project', projectName: 'project', lastPrompt: 'tidy up', modified: at, agent: 'claude', peerId: PEER }] } }),
      );
      await openList(page);
      await page.getByRole('button', { name: '履歴', exact: true }).click();
      await page.getByRole('button', { name: '移動', exact: true }).click();
    }

    test('is resumed on that server, and opened there', async ({ page }) => {
      const seen = await boot(page, [session('demo')], [lost('closed')]);
      await openFromHistory(page);
      await expect.poll(() => seen.asked).toEqual([{ ...RESUMED, what: RESUMED.what.replace('own', 'mac') }]);
      await expect.poll(() => active(page)).toBe(`${PEER}:back`);
      await expect.poll(() => seen.subscribed.at(-1)).toBe('mac back');
    });

    test('is made again on that server when its folder is not known', async ({ page }) => {
      const seen = await boot(page, [session('demo')], [lost('closed', { currentPath: undefined })]);
      await openFromHistory(page);
      await expect.poll(() => seen.asked).toEqual([{ what: 'POST mac /api/sessions', body: { name: 'closed', agent: 'claude' } }]);
      await expect.poll(() => active(page)).toBe(`${PEER}:back`);
      await expect.poll(() => seen.subscribed.at(-1)).toBe('mac back');
    });
  });
