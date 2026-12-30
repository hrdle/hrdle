import { expect, type Page, test } from '@playwright/test';
import { NOTIFICATION_NAVIGATION_EVENT, type NotificationTarget } from '../../../src/utils/notificationNavigation';
import { answerSubscribe, bootApp, pressInListHeader } from './fixtures';

/**
 * What opens a session: from outside the session list a notification, the main
 * being switched on and a workspace link, and on a phone the list itself. Each
 * has to add the session, bring it to the front and move the layout to it, and
 * on a phone put the list away; what else each one does is checked beside it.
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
const PANES: Record<string, number[]> = { demo: [1], notes: [2, 3], home: [4], solo: [5] };

interface Heard {
  subscribed: string[];
  focused: string[];
  /** Sends the sessions list again, as the server does whenever anything in it changes. */
  pushList: (sessions?: object[]) => void;
  /** Tells the terminals that the last block of `from` went to `to`. */
  moveAway: (from: string, to: string) => void;
}

async function boot(page: Page, sessions: object[] = SESSIONS, peerSessions?: object[]): Promise<Heard> {
  const heard: Heard = { subscribed: [], focused: [], pushList: () => {}, moveAway: () => {} };
  // The list is heard on a connection of its own, apart from the terminals'.
  const lists: ((sessions: object[]) => void)[] = [];
  const sockets: ((message: object) => void)[] = [];
  heard.moveAway = (sessionId, movedTo) => {
    for (const send of sockets) send({ type: 'session-exited', reason: 'moved', sessionId, movedTo });
  };
  let pushes = 0;
  heard.pushList = (next = sessions) => {
    pushes += 1;
    for (const push of lists) push(next.map((s) => ({ ...s, lastAccessedAt: `2026-01-01T00:00:0${pushes}.000Z` })));
  };
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await page.routeWebSocket('**/ws/**', (ws) => {
    const send = (message: object) => ws.send(JSON.stringify(message));
    sockets.push(send);
    const ofPeer = ws.url().includes('mac-mini');
    if (!ofPeer) lists.push((sessions) => send({ type: 'sessions-updated', sessions }));
    send({ type: 'sessions-updated', sessions: ofPeer ? peerSessions : sessions });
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
  await bootApp(page, { sessions, peerSessions, ownsWebSocket: true });
  await expect.poll(() => heard.subscribed.at(-1)).toBe('demo');
  return heard;
}

const dispatch = (page: Page, type: string, detail: object) =>
  page.evaluate(({ type, detail }) => void window.dispatchEvent(new CustomEvent(type, { detail })), { type, detail });
const notify = (page: Page, target: NotificationTarget) => dispatch(page, NOTIFICATION_NAVIGATION_EVENT, target);
const openMain = (page: Page, workspaceId: string, peerId?: string) => dispatch(page, 'hrdle-open-main', { workspaceId, peerId });
const openWorkspace = (page: Page, workspaceId: string, blockId?: string, peerId?: string) =>
  dispatch(page, 'hrdle-open-workspace', { workspaceId, blockId, peerId });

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

async function openSettings(page: Page) {
  await openList(page);
  await pressInListHeader(page, '設定');
  await expect(settings(page)).toBeVisible();
}

test('a pressed notification opens its session, found by the conversation it names', async ({ page }) => {
  const heard = await boot(page);
  await notify(page, { sessionId: 'conversation-notes' });
  await expectInFront(page, heard, 'notes');
});

test('a notification opened as a new window goes to its session and leaves the address clean', async ({ page }) => {
  const heard = await boot(page);
  await page.goto('/?notify-session=notes&notify-peer=local');
  await expect.poll(() => heard.subscribed.at(-1)).toBe('notes');
  await expect.poll(async () => (await saved(page)).active).toBe('local:notes');
  expect(new URL(page.url()).search).toBe('');
});

/**
 * Loads the app at `path` with the first load held at the last thing it waits
 * for until the session the address names has been opened.
 */
async function loadWithTheAddressFirst(page: Page, path: string, main: object = {}) {
  let opened = false;
  let answered = false;
  page.on('console', (message) => {
    if (/ loading=true .* active=local:notes /.test(message.text())) opened = true;
  });
  await page.route(/\/api\/main$/, async (route) => {
    await expect.poll(() => opened).toBe(true);
    await route.fulfill({ json: main });
    answered = true;
  });
  await page.goto(path);
  await expect.poll(() => answered).toBe(true);
}

for (const [name, path] of [['a notification', '/?notify-session=notes'], ['a workspace link', '/?workspace=notes']] as const) {
  test(`${name} that opens the app stays in front, beside what was open before`, async ({ page }) => {
    const heard = await boot(page, [...SESSIONS, MAIN]);
    await openMain(page, 'home');
    await expectInFront(page, heard, 'home');
    await loadWithTheAddressFirst(page, path);
    await expectInFront(page, heard, 'notes', ['local:demo', 'local:home', 'local:notes']);
    await page.waitForTimeout(300);
    await expectInFront(page, heard, 'notes', ['local:demo', 'local:home', 'local:notes']);
  });

  test(`${name} that opens the app where nothing was open before stays in front`, async ({ page }) => {
    const heard = await boot(page);
    await page.evaluate(() => {
      localStorage.removeItem('hrdle-open-sessions');
      localStorage.removeItem('hrdle-last-session-id');
    });
    await loadWithTheAddressFirst(page, path);
    await expectInFront(page, heard, 'notes', ['local:notes']);
    await page.waitForTimeout(300);
    await expectInFront(page, heard, 'notes', ['local:notes']);
  });

  test(`${name} that opens the app goes before a main just switched on, which opens the next time`, async ({ page }) => {
    const main = { available: true, enabled: true, enabledAt: at, workspaceId: 'home', folder: '~/main' };
    const heard = await boot(page, [...SESSIONS, MAIN]);
    await loadWithTheAddressFirst(page, path, main);
    await expectInFront(page, heard, 'notes');
    await page.unroute(/\/api\/main$/);
    await page.route(/\/api\/main$/, (route) => route.fulfill({ json: main }));
    await page.goto('/');
    await expect.poll(() => heard.subscribed.at(-1)).toBe('home');
  });
}

/** Loads `path` while the server cannot be reached, and leaves it so for longer than a target is kept. */
async function loadCutOff(page: Page, path: string) {
  let down = true;
  await page.route('**/api/**', (route) => (down ? route.abort('failed') : route.fallback()));
  await page.goto(path);
  await expect(page.getByText('サーバーに接続できませんでした')).toBeVisible();
  for (let i = 0; i < 6; i++) await page.clock.runFor(5000);
  return () => {
    down = false;
  };
}

for (const [name, path] of [['a notification', '/?notify-session=notes'], ['a workspace link', '/?workspace=notes']] as const)
  test(`${name} to a session that is not there once the server is reached is given up`, async ({ page }) => {
    await page.clock.install();
    const heard = await boot(page, [SESSIONS[0], MAIN]);
    const reconnect = await loadCutOff(page, path);
    const before = heard.subscribed.length;
    reconnect();
    await page.clock.runFor(11_000);
    await expect.poll(() => heard.subscribed.length, { timeout: 15_000 }).toBeGreaterThan(before);
    await page.clock.runFor(16_000);
    heard.pushList([...SESSIONS, MAIN]);
    await page.waitForTimeout(500);
    expect(await saved(page)).toEqual({ active: 'local:demo', open: ['local:demo'] });
    expect(heard.subscribed.at(-1)).toBe('demo');
  });

test('a link followed while the server cannot be reached keeps what was open before', async ({ page }) => {
  const heard = await boot(page, [...SESSIONS, MAIN]);
  await openMain(page, 'home');
  await expectInFront(page, heard, 'home');
  let down = true;
  let openedOverError = false;
  page.on('console', (message) => {
    if (/ loading=false .* active=local:notes /.test(message.text())) openedOverError ||= down;
  });
  await page.route(/\/api\/sessions/, (route) => (down ? route.abort('failed') : route.fallback()));
  await page.goto('/?workspace=notes');
  await expect.poll(() => openedOverError).toBe(true);
  down = false;
  await page.evaluate(() => void window.dispatchEvent(new Event('online')));
  await expectInFront(page, heard, 'notes', ['local:demo', 'local:home', 'local:notes']);
});

for (const [name, open] of [
  ['a notification', (page: Page) => notify(page, { sessionId: 'notes' })],
  ['a workspace link', (page: Page) => openWorkspace(page, 'notes')],
] as const) {
  test(`${name} puts away the session list`, async ({ page }) => {
    const heard = await boot(page);
    await openList(page);
    await open(page);
    await expectInFront(page, heard, 'notes');
    await expect(list(page)).toHaveCount(0);
  });

  test(`${name} puts away Settings, and the list it was opened from`, async ({ page }) => {
    const heard = await boot(page);
    await openList(page);
    await pressInListHeader(page, '設定');
    await expect(settings(page)).toBeVisible();
    await open(page);
    await expectInFront(page, heard, 'notes');
    await expect(settings(page)).toHaveCount(0);
    await expect(list(page)).toHaveCount(0);
  });

  test(`what was being typed in Settings is still there after ${name}`, async ({ page }) => {
    const heard = await boot(page);
    await openSettings(page);
    await page.getByRole('button', { name: /^サーバー/ }).click();
    await page.getByRole('button', { name: 'サーバーを追加', exact: true }).click();
    await page.locator('#peer-nickname').fill('my mac');
    await open(page);
    await expectInFront(page, heard, 'notes');
    await expect(page.locator('#peer-nickname')).toBeHidden();
    await expect(page.locator('[data-field-keyboard]')).toHaveCount(0);
    await openList(page);
    await pressInListHeader(page, '設定');
    await expect(page.locator('#peer-nickname')).toBeVisible();
    await expect(page.locator('#peer-nickname')).toHaveValue('my mac');
  });
}

test('what was being typed in Settings outlasts the main opened and a page asked for by name, on a phone held sideways too', async ({ page }) => {
  if (isPhone()) await page.setViewportSize({ width: 851, height: 393 });
  const heard = await boot(page);
  await openSettings(page);
  await page.getByRole('button', { name: /^サーバー/ }).click();
  await page.getByRole('button', { name: 'サーバーを追加', exact: true }).click();
  await page.locator('#peer-nickname').fill('my mac');
  await notify(page, { sessionId: 'notes' });
  await expectInFront(page, heard, 'notes');
  await expect(page.locator('#peer-nickname')).toBeHidden();
  await openMain(page, 'demo');
  await dispatch(page, 'hrdle-open-settings', { page: 'voice' });
  await expect(page.locator('#peer-nickname')).toBeVisible();
  await expect(page.locator('#peer-nickname')).toHaveValue('my mac');
});

for (const [name, item] of [['Settings', '設定'], ['the move sheet', '移動…']] as const)
  test(`${name}, opened from a pane's menu, gives the focus back to the menu's button`, async ({ page }) => {
    test.skip(isPhone(), 'a phone has the menu in its header');
    await boot(page);
    const menu = page.getByRole('button', { name: 'このペインの操作' }).first();
    await menu.click();
    await page.getByRole('button', { name: item, exact: true }).filter({ visible: true }).first().click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(menu).toBeFocused();
  });

test('Settings opened again gives the focus back to what opened it this time', async ({ page }) => {
  test.skip(isPhone(), "a phone's list keeps Settings behind a menu, which is gone by then");
  const heard = await boot(page);
  await page.getByRole('button', { name: 'このペインの操作' }).first().click();
  await page.getByRole('button', { name: '設定', exact: true }).filter({ visible: true }).first().click();
  await expect(settings(page)).toBeVisible();
  await notify(page, { sessionId: 'notes' });
  await expectInFront(page, heard, 'notes');
  await openSettings(page);
  await page.keyboard.press('Escape');
  await expect(settings(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '設定', exact: true }).filter({ visible: true }).first()).toBeFocused();
});

test('Settings put away is come back to on the page it was on', async ({ page }) => {
  const heard = await boot(page);
  await openSettings(page);
  await page.getByRole('button', { name: /^サーバー/ }).click();
  const add = page.getByRole('button', { name: 'サーバーを追加', exact: true });
  await expect(add).toBeVisible();
  await notify(page, { sessionId: 'notes' });
  await expectInFront(page, heard, 'notes');
  await expect(add).toBeHidden();
  await openList(page);
  await pressInListHeader(page, '設定');
  await expect(add).toBeVisible();
  // Closed by hand, it starts over.
  if (isPhone()) await page.getByRole('button', { name: '設定の一覧に戻る' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).filter({ visible: true }).last().click();
  await expect(settings(page)).toHaveCount(0);
  await pressInListHeader(page, '設定');
  await expect(settings(page)).toBeVisible();
  await expect(add).toHaveCount(0);
});

test('a sheet open in Settings has the focus when it is come back to, and gives it back to Settings', async ({ page }) => {
  const heard = await boot(page);
  await page.route(/\/api\/main$/, (route) => route.fulfill({ json: { available: true, enabled: false, folder: '', defaultFolder: '~/main' } }));
  await page.goto('/');
  await openSettings(page);
  await page.getByRole('button', { name: /^Main/ }).click();
  const mainSwitch = page.getByRole('switch');
  await mainSwitch.click();
  const folder = page.locator('#main-folder');
  await folder.fill('~/typed');
  await notify(page, { sessionId: 'notes' });
  await expectInFront(page, heard, 'notes');
  await expect(folder).toBeHidden();
  await openList(page);
  await pressInListHeader(page, '設定');
  await expect(folder).toHaveValue('~/typed');
  await expect.poll(() => folder.evaluate((el) => !!el.closest('[role=dialog]')?.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(folder).toHaveCount(0);
  await expect(mainSwitch).toBeFocused();
});

test('a block followed to the session it was moved to leaves Settings open', async ({ page }) => {
  const heard = await boot(page);
  await openSettings(page);
  heard.moveAway('demo', 'notes');
  await expectInFront(page, heard, 'notes');
  await expect(settings(page)).toBeVisible();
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

test('a second link focuses its own block', async ({ page }) => {
  const heard = await boot(page);
  await openWorkspace(page, 'notes', '%3');
  await expect.poll(() => heard.focused.at(-1)).toBe('%3');
  await openWorkspace(page, 'notes', '%2');
  await expect.poll(() => heard.focused.at(-1)).toBe('%2');
});

test('a workspace link in the address opens its session and leaves the address clean', async ({ page }) => {
  const heard = await boot(page);
  await page.goto('/?workspace=notes');
  await expect.poll(() => heard.subscribed.at(-1)).toBe('notes');
  expect(new URL(page.url()).search).toBe('');
});

test('a workspace link waits for the list to have its session', async ({ page }) => {
  const heard = await boot(page);
  await openWorkspace(page, 'home');
  await page.waitForTimeout(300);
  expect(heard.subscribed.at(-1)).toBe('demo');
  heard.pushList([...SESSIONS, MAIN]);
  await expectInFront(page, heard, 'home');
});

test('of two servers with the same session, the one that was named is opened', async ({ page }) => {
  const both = [...SESSIONS, MAIN];
  const heard = await boot(page, both, both);
  const active = async () => (await saved(page)).active;
  await openWorkspace(page, 'notes', undefined, 'mac');
  await expect.poll(active).toBe('mac:notes');
  // The layout is asked for that server's too. The stub's peer id is not the
  // shape of a real one, so the key goes out whole instead of being split.
  await expect.poll(() => heard.subscribed.at(-1)).toBe('mac:notes');
  await openWorkspace(page, 'notes');
  await expect.poll(active).toBe('local:notes');
  await notify(page, { sessionId: 'notes', peerId: 'mac' });
  await expect.poll(active).toBe('mac:notes');
  await notify(page, { sessionId: 'notes', peerId: 'local' });
  await expect.poll(active).toBe('local:notes');
  await openMain(page, 'home', 'mac');
  await expect.poll(active).toBe('mac:home');
  await openMain(page, 'home');
  await expect.poll(active).toBe('local:home');
  // One the list does not have is still the named server's.
  await openMain(page, 'unlisted', 'mac');
  await expect.poll(active).toBe('mac:unlisted');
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

test('two opened at once are both kept, and the later one is in front', async ({ page }) => {
  const heard = await boot(page, [...SESSIONS, MAIN]);
  await page.evaluate(() => {
    for (const workspaceId of ['notes', 'home'])
      window.dispatchEvent(new CustomEvent('hrdle-open-main', { detail: { workspaceId } }));
  });
  await expectInFront(page, heard, 'home', ['local:demo', 'local:notes', 'local:home']);
});

for (const [name, open] of [
  ['a notification', (page: Page) => notify(page, { sessionId: 'notes' })],
  ['a workspace link', (page: Page) => openWorkspace(page, 'notes')],
] as const)
  test(`${name} already followed does not pull the screen back when the list changes`, async ({ page }) => {
    const heard = await boot(page);
    await open(page);
    await expectInFront(page, heard, 'notes');
    // The main's event is the one route that waits for nothing.
    await openMain(page, 'demo');
    await expectInFront(page, heard, 'demo', ['local:demo', 'local:notes']);
    heard.pushList();
    await page.waitForTimeout(300);
    await expectInFront(page, heard, 'demo', ['local:demo', 'local:notes']);
  });

test.describe("the phone's session list", () => {
  test.beforeEach(() => test.skip(!isPhone(), 'only the phone lists its sessions on a screen of the app'));

  for (const [held, size] of [['upright', null], ['sideways', { width: 851, height: 393 }]] as const)
    for (const [name, open] of [
      ['a notification', (page: Page) => notify(page, { sessionId: 'home' })],
      ['the main', (page: Page) => openMain(page, 'home')],
      ['a workspace link', (page: Page) => openWorkspace(page, 'home')],
    ] as const)
      test(`${name} puts it away, held ${held}`, async ({ page }) => {
        if (size) await page.setViewportSize(size);
        const heard = await boot(page, [...SESSIONS, MAIN]);
        await openList(page);
        await open(page);
        await expectInFront(page, heard, 'home');
        await expect(list(page)).toHaveCount(0);
      });

  const card = (page: Page, name: RegExp) => page.getByRole('button', { name }).and(page.locator(':not([aria-expanded])'));

  test('a card opens its session', async ({ page }) => {
    const heard = await boot(page, [...SESSIONS, session('solo', [block(5, true)])]);
    await openList(page);
    await card(page, /^solo/).click();
    await expectInFront(page, heard, 'solo');
    await expect(list(page)).toHaveCount(0);
  });

  test("a block's row opens its session at that block", async ({ page }) => {
    const heard = await boot(page);
    await openList(page);
    await page.getByRole('button', { name: 'notes の詳細を開く' }).click();
    await card(page, /^シェル/).nth(1).click();
    await expectInFront(page, heard, 'notes');
    await expect.poll(() => heard.focused.at(-1)).toBe('%3');
    await expect(list(page)).toHaveCount(0);
  });

  test('a closed session, opened from the history, is resumed and what it came back as is opened', async ({ page }) => {
    const closed = session('closed', [], { state: 'lost', agent: 'claude', ccSessionId: 'conversation-closed' });
    const heard = await boot(page, [...SESSIONS, closed]);
    const project = { dirName: 'project', projectPath: '/home/dev/project', projectName: 'project', sessionCount: 1, latestModified: at, peerId: 'local' };
    await page.route('**/api/peers/projects', (route) => route.fulfill({ json: { projects: [project] } }));
    await page.route('**/api/peers/local/projects/project/conversations', (route) =>
      route.fulfill({ json: { conversations: [{ sessionId: 'conversation-closed', projectPath: '/home/dev/project', projectName: 'project', lastPrompt: 'tidy up', modified: at, agent: 'claude', peerId: 'local' }] } }),
    );
    let asked: unknown;
    await page.route('**/api/conversations/conversation-closed/resume', (route) => {
      asked = route.request().postDataJSON();
      return route.fulfill({ json: { sessionId: 'home', name: 'home' } });
    });
    await openList(page);
    await page.getByRole('button', { name: '履歴', exact: true }).click();
    await page.getByRole('button', { name: '移動', exact: true }).click();
    await expectInFront(page, heard, 'home');
    expect(asked).toEqual({ projectPath: '/home/dev/project', agent: 'claude' });
    await expect(list(page)).toHaveCount(0);
  });
});
