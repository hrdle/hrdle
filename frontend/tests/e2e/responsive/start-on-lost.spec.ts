import { expect, type Page, test } from '@playwright/test';
import { OPEN_FILE_EVENT } from '../../../src/utils/codex-sandbox-links';
import { NOTIFICATION_NAVIGATION_EVENT } from '../../../src/utils/notificationNavigation';
import { answerSubscribe, bootApp } from './fixtures';

/**
 * Starting the app when what was open last time is lost: what still runs is
 * shown, or else the list, and nothing is resumed that was not asked for.
 */

const at = '2026-01-01T00:00:00.000Z';
const session = (id: string, more: object = {}) => ({
  id, name: id, instanceId: `${id}-1`, createdAt: at, lastAccessedAt: at, state: 'idle', currentPath: '/home/dev/project',
  blocks: [{ blockId: '%1', isActive: true, currentCommand: 'zsh', currentPath: '/home/dev/project' }], ...more,
});
const lost = (id: string, more: object = {}) =>
  session(id, { state: 'lost', agent: 'claude', ccSessionId: `conversation-${id}`, blocks: undefined, ...more });

const isPhone = () => test.info().project.name === 'responsive-mobile';
const PEER = 'p_1a';
const FAILED = '会話の再開に失敗しました';

interface Start {
  sessions: object[];
  peerSessions?: object[];
  /** The sessions the app had open, the last one in front; none for a device that never opened any. */
  open?: string[];
  /** The one a tablet's panes were on, where that is not the last of `open`. */
  panes?: string;
  split?: boolean;
  address?: string;
  main?: object;
}

interface Seen {
  subscribed: string[];
  asked: string[];
  held: Promise<void>;
  refuse: boolean;
  /** Fail the list as an unreachable server does. */
  down: boolean;
  /** Awaited before the other server gives its list. */
  peerHeld: Promise<void>;
  pushList: (sessions: object[]) => void;
}

async function start(page: Page, options: Start, before?: (seen: Seen) => void): Promise<Seen> {
  const { sessions, peerSessions, open = [], panes = open.at(-1), split, address = '/', main } = options;
  const seen: Seen = { subscribed: [], asked: [], held: Promise.resolve(), refuse: false, down: false, peerHeld: Promise.resolve(), pushList: () => {} };
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await page.routeWebSocket('**/ws/**', (ws) => {
    const send = (message: object) => ws.send(JSON.stringify(message));
    const ofPeer = ws.url().includes('mac-mini');
    if (ofPeer) void seen.peerHeld.then(() => send({ type: 'sessions-updated', sessions: peerSessions }));
    else {
      seen.pushList = (next) => send({ type: 'sessions-updated', sessions: next });
      seen.pushList(sessions);
    }
    send({ type: 'ready' });
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'ping') send({ type: 'pong', timestamp: msg.timestamp });
      if (msg.type !== 'subscribe') return;
      seen.subscribed.push(`${ofPeer ? 'mac' : 'own'} ${msg.sessionId}`);
      answerSubscribe(ws, msg, ['%1']);
      send({ type: 'layout', sessionId: msg.sessionId, layout: { type: 'leaf', x: 0, y: 0, width: 80, height: 24, blockId: '%1' }, zoomedPaneId: null });
    });
  });
  await bootApp(page, { sessions, peerSessions, ownsWebSocket: true });
  await page.route('**/blank', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto('/blank');
  if (peerSessions) {
    const peers = [
      { id: 'local', nickname: 'here', url: '', status: 'online' },
      { id: PEER, nickname: 'mac-mini', url: 'https://mac-mini.example.ts.net:5924', color: '#a855f7', status: 'online' },
    ];
    await page.route(/\/api\/peers$/, (route) => route.fulfill({ json: { peers } }));
  }
  if (main) await page.route(/\/api\/main$/, (route) => route.fulfill({ json: main }));
  await page.route(/\/api\/(sessions(\?.*)?|conversations\/[^/]+\/resume)$/, async (route) => {
    const request = route.request();
    if (seen.down) return route.abort('failed');
    if (request.method() === 'GET') return route.fallback();
    const { host, pathname } = new URL(request.url());
    seen.asked.push(`${host.startsWith('mac-mini') ? 'mac' : 'own'} ${pathname}`);
    await seen.held;
    if (seen.refuse) return route.fulfill({ status: 500, json: { error: 'refused' } });
    return route.fulfill({ json: pathname.endsWith('/resume') ? { sessionId: 'back', name: 'back' } : session('back') });
  });
  await page.evaluate(
    ({ open, panes, split, phone }) => {
      for (const key of ['hrdle-open-sessions', 'hrdle-last-session-id', 'hrdle-desktop-state']) localStorage.removeItem(key);
      if (open.length === 0) return;
      localStorage.setItem('hrdle-open-sessions', JSON.stringify(open));
      localStorage.setItem('hrdle-last-session-id', open.at(-1) as string);
      if (phone) return;
      const pane = (id: string) => ({ type: 'terminal', sessionKey: panes, id });
      const root = split
        ? { type: 'split', id: 's', direction: 'horizontal', ratio: [50, 50], children: [pane('%1'), pane('%2')] }
        : pane('%1');
      localStorage.setItem('hrdle-desktop-state', JSON.stringify({ root, activePane: '%1' }));
    },
    { open, panes, split, phone: isPhone() },
  );
  seen.subscribed.length = 0;
  seen.asked.length = 0;
  before?.(seen);
  await page.goto(address);
  return seen;
}

function hold(): [Promise<void>, () => void] {
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  return [held, () => answer()];
}

const list = (page: Page) => page.getByRole('button', { name: '履歴', exact: true });
const remembered = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('hrdle-open-sessions') ?? '[]') as string[]);
const card = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(`^${name}`) }).and(page.locator(':not([aria-expanded])')).last();

/** On screen, with nothing resumed or made and no lost session connected to. */
async function expectShown(page: Page, seen: Seen, id: string) {
  await expect.poll(() => seen.subscribed.at(-1)).toBe(id);
  await page.waitForTimeout(300);
  expect(new Set(seen.subscribed)).toEqual(new Set([id]));
  expect(seen.asked).toEqual([]);
  await expect(list(page)).toHaveCount(0);
}

async function expectList(page: Page, seen: Seen) {
  await expect(list(page)).toBeVisible();
  await page.waitForTimeout(300);
  await expect(list(page)).toBeVisible();
  expect(seen.subscribed).toEqual([]);
  expect(seen.asked).toEqual([]);
}

for (const held of ['upright', 'sideways'] as const)
  test.describe(`started where what was open is lost, held ${held}`, () => {
    test.beforeEach(async ({ page }) => {
      test.skip(held === 'sideways' && !isPhone(), 'only a phone is turned');
      if (held === 'sideways') await page.setViewportSize({ width: 851, height: 393 });
    });

    test('all of it: the list is shown, not a session that was not open', async ({ page }) => {
      const seen = await start(page, { sessions: [session('other'), lost('a'), lost('b')], open: ['local:a', 'local:b'] });
      await expectList(page, seen);
      // Forgotten only once something else is opened.
      expect(await remembered(page)).toEqual(['local:a', 'local:b']);
      await card(page, 'other').click();
      await expectShown(page, seen, 'own other');
    });

    test('a lost one picked from that list is resumed and opened', async ({ page }) => {
      const seen = await start(page, { sessions: [lost('a')], open: ['local:a'] });
      await expectList(page, seen);
      await page.getByRole('button', { name: '再開', exact: true }).click();
      await expect.poll(() => seen.subscribed).toEqual(['own back']);
      expect(seen.asked).toEqual(['own /api/conversations/conversation-a/resume']);
      await expect(list(page)).toHaveCount(0);
    });

    test('the one in front: another that was open is shown', async ({ page }) => {
      const seen = await start(page, { sessions: [lost('a'), session('other'), session('b')], open: ['local:b', 'local:a'] });
      await expectShown(page, seen, 'own b');
      expect(await remembered(page)).toEqual(['local:b']);
    });

    test('one behind: the one in front stays, and none that runs is forgotten', async ({ page }) => {
      const seen = await start(page, { sessions: [lost('a'), session('b'), session('c')], open: ['local:b', 'local:a', 'local:c'] });
      await expectShown(page, seen, 'own c');
      expect(await remembered(page)).toEqual(['local:b', 'local:c']);
    });

    test('nothing was open: the first that runs is shown', async ({ page }) => {
      const seen = await start(page, { sessions: [lost('a'), session('b')] });
      await expectShown(page, seen, 'own b');
    });

    test('nothing was open and none runs: the list is shown, and no first session is made', async ({ page }) => {
      const seen = await start(page, { sessions: [lost('a')] });
      await expectList(page, seen);
    });

    test('and the server is reached only later', async ({ page }) => {
      const seen = await start(page, { sessions: [lost('a'), session('b')], open: ['local:b', 'local:a'] }, (s) => { s.down = true; });
      await expect(page.getByText('サーバーに接続できませんでした')).toBeVisible();
      seen.down = false;
      await page.getByRole('button', { name: '再試行', exact: true }).click();
      await expectShown(page, seen, 'own b');
    });

    for (const [name, address] of [['a notification', '/?notify-session=conversation-a&notify-peer=local'], ['a link', '/?workspace=a']] as const) {
      test(`by ${name} for it: the list until it is back`, async ({ page }) => {
        const [resume, answer] = hold();
        const seen = await start(page, { sessions: [session('other'), lost('a')], open: ['local:a'], address }, (s) => { s.held = resume; });
        await expect.poll(() => seen.asked).toEqual(['own /api/conversations/conversation-a/resume']);
        await expect(list(page)).toBeVisible();
        answer();
        await expect.poll(() => seen.subscribed).toEqual(['own back']);
        await expect(list(page)).toHaveCount(0);
        expect(seen.asked).toHaveLength(1);
      });

      test(`by ${name} for it, which fails: it says so over the list`, async ({ page }) => {
        const seen = await start(page, { sessions: [session('other'), lost('a')], open: ['local:a'], address }, (s) => { s.refuse = true; });
        await expect(page.getByText(FAILED)).toBeVisible();
        await expect(list(page)).toBeVisible();
        expect(seen.subscribed).toEqual([]);
        expect(seen.asked).toHaveLength(1);
      });
    }

    test("by a notification for another server's, which fails, with no session here", async ({ page }) => {
      const seen = await start(
        page,
        { sessions: [], peerSessions: [lost('a')], open: [`${PEER}:a`], address: `/?notify-session=conversation-a&notify-peer=${PEER}` },
        (s) => { s.refuse = true; },
      );
      await expect(page.getByText(FAILED)).toBeVisible();
      await expect(list(page)).toBeVisible();
      expect(seen.asked).toEqual(['mac /api/conversations/conversation-a/resume']);
    });
  });

const switchedOn = { available: true, enabled: true, enabledAt: at, workspaceId: 'home', folder: '~/main' };

test('a main just switched on opens over a lost session that was open', async ({ page }) => {
  const seen = await start(page, { sessions: [lost('a'), session('home', { main: true })], open: ['local:a'], main: switchedOn });
  await expectShown(page, seen, 'own home');
});

test('a session that is lost while it is on screen stays there', async ({ page }) => {
  const seen = await start(page, { sessions: [session('a'), session('b')], open: ['local:b', 'local:a'] });
  await expectShown(page, seen, 'own a');
  seen.pushList([lost('a'), session('b')]);
  await page.waitForTimeout(500);
  await expect(list(page)).toHaveCount(0);
  expect(new Set(seen.subscribed)).toEqual(new Set(['own a']));
});

test.describe("a tablet's panes, remembered apart from what the app had open", () => {
  test.beforeEach(() => test.skip(isPhone(), 'a phone remembers no panes'));

  const paneKeys = (page: Page) =>
    page.evaluate(() => [...new Set((localStorage.getItem('hrdle-desktop-state') ?? '').match(/"sessionKey":("[^"]*"|null)/g))]);

  test('stay on a session that runs, whatever the app had open', async ({ page }) => {
    const seen = await start(page, { sessions: [lost('a'), session('b'), session('c')], open: ['local:b', 'local:a'], panes: 'local:c' });
    await expectShown(page, seen, 'own c');
  });

  test('stay on a session that runs when all the app had open is lost', async ({ page }) => {
    const seen = await start(page, { sessions: [lost('a'), session('c')], open: ['local:a'], panes: 'local:c' });
    await expectShown(page, seen, 'own c');
  });

  test('that were split on a lost session all go to the one shown', async ({ page }) => {
    const seen = await start(page, { sessions: [lost('a'), session('b')], open: ['local:b'], panes: 'local:a', split: true });
    await expectShown(page, seen, 'own b');
    expect(await paneKeys(page)).toEqual(['"sessionKey":"local:b"']);
  });

  for (const [name, sessions, open] of [
    ['none runs', [lost('a')], ['local:gone']],
    ['what the app had open is lost', [session('other'), lost('a')], ['local:a']],
  ] as const)
    test(`on a session that is in no list, where ${name}, give way to the list`, async ({ page }) => {
      const seen = await start(page, { sessions: [...sessions], open: [...open], panes: 'local:gone' });
      await expect(list(page)).toBeVisible({ timeout: 10_000 });
      expect(seen.asked).toEqual([]);
    });

  test('left empty resume a lost session picked in them', async ({ page }) => {
    const seen = await start(page, { sessions: [lost('a'), session('b')], open: ['local:a'] });
    await expectList(page, seen);
    await page.keyboard.press('Escape');
    await expect(list(page)).toHaveCount(0);
    await page.getByRole('button', { name: /^a ~/ }).click();
    await expect.poll(() => seen.subscribed).toEqual(['own back']);
    expect(seen.asked).toEqual(['own /api/conversations/conversation-a/resume']);
  });

  test("stay on another server's session that runs", async ({ page }) => {
    const seen = await start(page, { sessions: [lost('a'), session('b')], peerSessions: [session('c')], open: ['local:b', 'local:a'], panes: `${PEER}:c` });
    await expect.poll(() => seen.subscribed.at(-1)).toBe('mac c');
    await page.waitForTimeout(500);
    expect(seen.subscribed.at(-1)).toBe('mac c');
    await expect(list(page)).toHaveCount(0);
  });

  test("leave another server's lost session for one that was open here", async ({ page }) => {
    const seen = await start(page, { sessions: [session('b')], peerSessions: [lost('c')], open: ['local:b'], panes: `${PEER}:c` });
    await expect.poll(() => seen.subscribed.at(-1)).toBe('own b');
    expect(seen.asked).toEqual([]);
    await expect(list(page)).toHaveCount(0);
  });

  test("leave another server's lost session for the list where nothing else that was open runs", async ({ page }) => {
    const seen = await start(page, { sessions: [lost('a'), session('b')], peerSessions: [lost('c')], open: ['local:a'], panes: `${PEER}:c` });
    await expect(list(page)).toBeVisible();
    expect(await paneKeys(page)).toEqual(['"sessionKey":null']);
    expect(seen.asked).toEqual([]);
  });

  test("leave a session picked before another server's list came where it is", async ({ page }) => {
    const [peerList, answer] = hold();
    const seen = await start(
      page,
      { sessions: [session('b'), session('d')], peerSessions: [lost('c')], open: ['local:b'], panes: `${PEER}:c` },
      (s) => { s.peerHeld = peerList; },
    );
    await expect.poll(() => seen.subscribed.at(-1)).toBe('mac c');
    await page.locator('[data-onboarding="session-list"]').first().click();
    await card(page, 'd').click();
    await expect.poll(() => seen.subscribed.at(-1)).toBe('own d');
    answer();
    await page.waitForTimeout(500);
    expect(seen.subscribed.at(-1)).toBe('own d');
    await expect(list(page)).toHaveCount(0);
  });
});

test('a notification pressed while the list is up opens its session', async ({ page }) => {
  const seen = await start(page, { sessions: [lost('a'), session('b')], open: ['local:a'] });
  await expectList(page, seen);
  await page.evaluate((type) => void window.dispatchEvent(new CustomEvent(type, { detail: { sessionId: 'b' } })), NOTIFICATION_NAVIGATION_EVENT);
  await expectShown(page, seen, 'own b');
});

test('a first visit where none runs is shown the list with one tour over it', async ({ page }) => {
  const seen = await start(page, { sessions: [lost('a')] }, () => {
    // Comes after the fixture's, which marks every tour as done.
    void page.addInitScript(() => {
      for (const key of Object.keys(localStorage)) if (key.startsWith('hrdle-onboarding')) localStorage.removeItem(key);
    });
  });
  await expect(list(page)).toBeVisible();
  // The terminal's tour waits for the first screen to settle.
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('onboarding-tooltip')).toHaveCount(1);
  expect(seen.asked).toEqual([]);
});

for (const held of ['upright', 'sideways'] as const)
  test(`a file opened from the list the app started on is shown, and put away for the list, held ${held}`, async ({ page }) => {
    test.skip(held === 'sideways' && !isPhone(), 'only a phone is turned');
    if (held === 'sideways') await page.setViewportSize({ width: 851, height: 393 });
    const seen = await start(page, { sessions: [lost('a')], open: ['local:a'] });
    await page.route('**/api/files/**', (route) => {
      const file = { name: 'notes.md', path: '/home/dev/project/notes.md', type: 'file', size: 5, modifiedAt: at, isHidden: false, extension: 'md' };
      return route.fulfill({
        json: new URL(route.request().url()).pathname.endsWith('/list')
          ? { path: '/home/dev/project', parentPath: '/home/dev', files: [file] }
          : { file: { path: file.path, content: 'what the file says', encoding: 'utf-8', mimeType: 'text/markdown', size: 5, truncated: false } },
      });
    });
    await expectList(page, seen);
    if (isPhone()) {
      // Nothing is under the list to go back to.
      await page.goBack();
      await page.waitForTimeout(300);
      await expect(list(page)).toBeVisible();
    }
    await page.evaluate((type) => void window.dispatchEvent(new CustomEvent(type, { detail: { path: '/home/dev/project/notes.md' } })), OPEN_FILE_EVENT);
    await expect(list(page)).toHaveCount(0);
    const files = page.getByText('what the file says').filter({ visible: true }).first();
    await expect(files).toBeVisible();
    if (!isPhone()) return;
    await page.goBack();
    await expect(files).toBeHidden();
    await expect(list(page)).toBeVisible();
  });
