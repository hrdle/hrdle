import { expect, type Page, test } from '@playwright/test';
import { NOTIFICATION_NAVIGATION_EVENT } from '../../../src/utils/notificationNavigation';
import { answerSubscribe, bootApp } from './fixtures';

/**
 * Bringing back a session whose workspace is gone: by its card, the main's, from
 * the history, by its number, by a notification or by a link.
 */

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
  /** Awaited before a resume or a create is answered. */
  held: Promise<void>;
  /** Answer them with an error. */
  refuse: boolean;
  /** Sends the sessions list again, as the server does whenever anything in it changes. */
  pushList: (sessions?: object[]) => void;
}

async function boot(page: Page, sessions: object[], peerSessions?: object[], panes = ['%1']): Promise<Seen> {
  const seen: Seen = { subscribed: [], asked: [], held: Promise.resolve(), refuse: false, pushList: () => {} };
  const lists: ((sessions: object[]) => void)[] = [];
  let pushes = 0;
  seen.pushList = (next = sessions) => {
    pushes += 1;
    for (const push of lists) push(next.map((s) => ({ ...s, lastAccessedAt: `2026-01-01T00:00:0${pushes}.000Z` })));
  };
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
  await page.routeWebSocket('**/ws/**', (ws) => {
    const send = (message: object) => ws.send(JSON.stringify(message));
    const ofPeer = ws.url().includes('mac-mini');
    if (!ofPeer) lists.push((sessions) => send({ type: 'sessions-updated', sessions }));
    send({ type: 'sessions-updated', sessions: ofPeer ? peerSessions : sessions });
    send({ type: 'ready' });
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'ping') send({ type: 'pong', timestamp: msg.timestamp });
      if (msg.type !== 'subscribe') return;
      seen.subscribed.push(`${ofPeer ? 'mac' : 'own'} ${msg.sessionId}`);
      answerSubscribe(ws, msg, panes);
      const width = Math.floor(81 / panes.length) - 1;
      const leaves = panes.map((blockId, i) => ({ type: 'leaf', x: i * (width + 1), y: 0, width, height: 24, blockId }));
      const layout = leaves.length === 1 ? leaves[0] : { type: 'horizontal', x: 0, y: 0, width: 80, height: 24, children: leaves };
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

  await page.route(/\/api\/(sessions(\/closed)?|conversations\/conversation-closed\/resume)$/, async (route) => {
    const request = route.request();
    const { host, pathname } = new URL(request.url());
    if (request.method() === 'GET') return route.fallback();
    const server = host.startsWith('mac-mini') ? 'mac' : 'own';
    seen.asked.push({ what: `${request.method()} ${server} ${pathname}`, body: request.postDataJSON() });
    if (request.method() === 'DELETE') return route.fulfill({ json: { success: true } });
    await seen.held;
    if (seen.refuse) return route.fulfill({ status: 500, json: { error: 'refused' } });
    return route.fulfill({
      json: pathname.endsWith('/resume') ? { sessionId: 'back', name: 'back' } : session('back', { blocks: undefined }),
    });
  });
  return seen;
}

/** Holds the answers to a resume or a create until what it returns is called. */
function hold(seen: Seen): () => void {
  let answer = () => {};
  seen.held = new Promise((resolve) => { answer = resolve; });
  return () => answer();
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

/** Lists a conversation in the history, the lost session's unless told another, on `peerId`'s machine. */
async function fillHistory(page: Page, peerId = 'local', sessionId = 'conversation-closed') {
  const project = { dirName: 'project', projectPath: '/home/dev/project', projectName: 'project', sessionCount: 1, latestModified: at, peerId };
  await page.route('**/api/peers/projects', (route) => route.fulfill({ json: { projects: [project] } }));
  await page.route(`**/api/peers/${peerId}/projects/project/conversations`, (route) =>
    route.fulfill({ json: { conversations: [{ sessionId, projectPath: '/home/dev/project', projectName: 'project', lastPrompt: 'tidy up', modified: at, agent: 'claude', peerId }] } }),
  );
}

async function goFromHistory(page: Page, peerId?: string) {
  await fillHistory(page, peerId);
  await openList(page);
  await pressGo(page);
}

async function pressGo(page: Page) {
  await page.getByRole('button', { name: '履歴', exact: true }).click();
  await page.getByRole('button', { name: '移動', exact: true }).click();
}

const list = (page: Page) => page.getByRole('button', { name: '履歴', exact: true });

/** The session on screen, as `peer:id`: a phone's is the app's, a tablet's is the one its panes hold. */
const inFront = async (page: Page) => (isPhone() ? active(page) : (await panesOf(page)).session);

const panesOf = (page: Page) =>
  page.evaluate(() => {
    const first = (node: { sessionKey?: string; children?: never[] }): string | undefined =>
      node.children ? first(node.children[0]) : node.sessionKey;
    const { root, activePane } = JSON.parse(localStorage.getItem('hrdle-desktop-state') ?? '{}');
    return { session: first(root), split: !!root.children, activePane };
  });

for (const held of ['upright', 'sideways'] as const)
  test.describe(`a lost session opened from the history, held ${held}`, () => {
    test.beforeEach(async ({ page }) => {
      test.skip(held === 'sideways' && !isPhone(), 'only a phone is turned');
      if (held === 'sideways') await page.setViewportSize(SIDEWAYS);
    });

    test("this server's is resumed and opened", async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed')]);
      await goFromHistory(page);
      await expect.poll(() => seen.asked).toEqual([RESUMED]);
      await expect.poll(() => inFront(page)).toBe('local:back');
      await expect.poll(() => seen.subscribed.at(-1)).toBe('own back');
      expect(seen.subscribed).not.toContain('own closed');
      await expect(list(page)).toHaveCount(0);
    });

    test("another server's is resumed on that server, and opened there", async ({ page }) => {
      const seen = await boot(page, [session('demo')], [lost('closed')]);
      await goFromHistory(page, PEER);
      await expect.poll(() => seen.asked).toEqual([{ ...RESUMED, what: RESUMED.what.replace('own', 'mac') }]);
      await expect.poll(() => inFront(page)).toBe(`${PEER}:back`);
      await expect.poll(() => seen.subscribed.at(-1)).toBe('mac back');
    });

    test('is made again on its server when its folder is not known', async ({ page }) => {
      const seen = await boot(page, [session('demo')], [lost('closed', { currentPath: undefined })]);
      await goFromHistory(page, PEER);
      await expect.poll(() => seen.asked).toEqual([{ what: 'POST mac /api/sessions', body: { name: 'closed', agent: 'claude' } }]);
      await expect.poll(() => inFront(page)).toBe(`${PEER}:back`);
      await expect.poll(() => seen.subscribed.at(-1)).toBe('mac back');
    });

    test('is made again when the id of its conversation is not known', async ({ page }) => {
      // Found by an id another agent left on it, which its own cannot be resumed by.
      const closed = lost('closed', { ccSessionId: undefined, agentSessionId: 'conversation-closed' });
      const seen = await boot(page, [session('demo'), closed]);
      await goFromHistory(page);
      await expect.poll(() => seen.asked).toEqual([
        { what: 'POST own /api/sessions', body: { name: 'closed', workingDir: '/home/dev/project', agent: 'claude' } },
      ]);
      await expect.poll(() => inFront(page)).toBe('local:back');
      await expect.poll(() => seen.subscribed.at(-1)).toBe('own back');
    });

    test('leaves the list and the session behind it in place until it is back', async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed')]);
      let answer = () => {};
      seen.held = new Promise((resolve) => { answer = resolve; });
      await goFromHistory(page);
      await expect.poll(() => seen.asked).toEqual([RESUMED]);
      await page.waitForTimeout(300);
      await expect(list(page)).toBeVisible();
      expect(await inFront(page)).toBe('local:demo');
      answer();
      await expect.poll(() => inFront(page)).toBe('local:back');
      await expect(list(page)).toHaveCount(0);
    });
  });

async function pressResume(page: Page) {
  await page.getByRole('button', { name: 'セッション', exact: true }).click();
  await page.getByRole('button', { name: '再開', exact: true }).click();
}

/** Lets an answer arrive and whatever follows from it be drawn. */
async function settle(page: Page, answer: () => void) {
  const answered = page.waitForResponse('**/resume');
  answer();
  await answered;
  await page.waitForTimeout(300);
}

async function closeList(page: Page) {
  if (isPhone()) await page.getByRole('button', { name: '戻る', exact: true }).click();
  else await page.keyboard.press('Escape');
  await expect(list(page)).toHaveCount(0);
}

const FAILED = '会話の再開に失敗しました';
const MADE = { what: 'POST own /api/sessions', body: { name: 'closed', workingDir: '/home/dev/project', agent: 'claude' } };
/** Found from the history by an id another agent left on it, which its own cannot be resumed by. */
const withoutConversation = () => lost('closed', { ccSessionId: undefined, agentSessionId: 'conversation-closed' });

const WAYS = {
  'from the history': goFromHistory,
  'by its card': async (page: Page) => {
    await openList(page);
    await pressResume(page);
  },
};

for (const held of ['upright', 'sideways'] as const)
  for (const [way, ask] of Object.entries(WAYS))
    test.describe(`a lost session brought back ${way}, held ${held}`, () => {
      test.beforeEach(async ({ page }) => {
        test.skip(held === 'sideways' && !isPhone(), 'only a phone is turned');
        if (held === 'sideways') await page.setViewportSize(SIDEWAYS);
      });

      test('that cannot be resumed says so, and what was open stays', async ({ page }) => {
        const seen = await boot(page, [session('demo'), lost('closed')]);
        seen.refuse = true;
        await ask(page);
        await expect(page.getByText(FAILED)).toBeVisible();
        expect(await inFront(page)).toBe('local:demo');
        expect(seen.subscribed.at(-1)).toBe('own demo');
        await expect(list(page)).toBeVisible();
      });

      test('can be asked for again after it failed', async ({ page }) => {
        const seen = await boot(page, [session('demo'), lost('closed')]);
        seen.refuse = true;
        await ask(page);
        await expect(page.getByText(FAILED)).toBeVisible();
        seen.refuse = false;
        await pressResume(page);
        await expect.poll(() => inFront(page)).toBe('local:back');
        expect(seen.asked).toEqual([RESUMED, RESUMED]);
      });

      test('does not take the place of a session picked while it was coming back', async ({ page }) => {
        const seen = await boot(page, [session('demo'), session('notes'), lost('closed')]);
        const answer = hold(seen);
        await ask(page);
        await expect.poll(() => seen.asked).toEqual([RESUMED]);
        await page.getByRole('button', { name: 'セッション', exact: true }).click();
        await page.getByRole('button', { name: /^notes/ }).and(page.locator(':not([aria-expanded])')).click();
        await expect.poll(() => inFront(page)).toBe('local:notes');
        await openList(page);
        await settle(page, answer);
        expect(await inFront(page)).toBe('local:notes');
        await expect(list(page)).toBeVisible();
      });

      test('does not take the place of a session picked by its number', async ({ page }) => {
        const seen = await boot(page, [session('demo'), session('notes'), lost('closed')]);
        const answer = hold(seen);
        await ask(page);
        await expect.poll(() => seen.asked).toEqual([RESUMED]);
        await closeList(page);
        // The number of the one already open: picked again, it is still a choice.
        await page.keyboard.press('Control+1');
        await settle(page, answer);
        expect(await inFront(page)).toBe('local:demo');
        expect(seen.subscribed).not.toContain('own back');
      });

      test('opens after the list was closed', async ({ page }) => {
        const seen = await boot(page, [session('demo'), lost('closed')]);
        const answer = hold(seen);
        await ask(page);
        await expect.poll(() => seen.asked).toEqual([RESUMED]);
        await closeList(page);
        answer();
        await expect.poll(() => inFront(page)).toBe('local:back');
      });

      test('opens in the pane it was asked for in, whichever is picked meanwhile', async ({ page }) => {
        test.skip(isPhone(), 'a phone shows one pane');
        const seen = await boot(page, [session('demo'), lost('closed')], undefined, ['%1', '%2']);
        const answer = hold(seen);
        const pane = (id: string) => page.locator(`[data-block-id="${id}"]`).first();
        await pane('%2').click();
        await expect.poll(() => panesOf(page)).toEqual({ session: 'local:demo', split: true, activePane: '%2' });
        await ask(page);
        await expect.poll(() => seen.asked).toEqual([RESUMED]);
        await closeList(page);
        await pane('%1').click();
        await expect.poll(async () => (await panesOf(page)).activePane).toBe('%1');
        answer();
        await expect.poll(() => panesOf(page)).toEqual({ session: 'local:back', split: true, activePane: '%2' });
      });

      for (const [next, press] of Object.entries({ 'the history': pressGo, 'its card': pressResume }))
        test(`and asked for again from ${next} meanwhile is made once`, async ({ page }) => {
          const seen = await boot(page, [session('demo'), withoutConversation()]);
          await fillHistory(page);
          const answer = hold(seen);
          await ask(page);
          await expect.poll(() => seen.asked).toEqual([MADE]);
          await press(page);
          await page.waitForTimeout(300);
          answer();
          await expect.poll(() => inFront(page)).toBe('local:back');
          await expect(list(page)).toHaveCount(0);
          expect(seen.asked).toEqual([MADE]);
        });

      test('and asked for twice says once that it failed', async ({ page }) => {
        const seen = await boot(page, [session('demo'), withoutConversation()]);
        seen.refuse = true;
        const answer = hold(seen);
        await ask(page);
        await expect.poll(() => seen.asked).toEqual([MADE]);
        await pressResume(page);
        await page.waitForTimeout(300);
        answer();
        await expect(page.getByText(FAILED)).toBeVisible();
        await page.waitForTimeout(300);
        await expect(page.getByText(FAILED)).toHaveCount(1);
        expect(seen.asked).toEqual([MADE]);
      });
    });

for (const held of ['upright', 'sideways'] as const)
  test.describe(`Resume on a card, held ${held}`, () => {
    test.beforeEach(async ({ page }) => {
      test.skip(held === 'sideways' && !isPhone(), 'only a phone is turned');
      if (held === 'sideways') await page.setViewportSize(SIDEWAYS);
    });

    test("asks another server for that server's session", async ({ page }) => {
      const seen = await boot(page, [session('demo')], [lost('closed')]);
      await WAYS['by its card'](page);
      await expect.poll(() => seen.asked).toEqual([{ ...RESUMED, what: RESUMED.what.replace('own', 'mac') }]);
      await expect.poll(() => inFront(page)).toBe(`${PEER}:back`);
      await expect.poll(() => seen.subscribed.at(-1)).toBe('mac back');
    });

    test('makes a session again whose folder is not known', async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed', { currentPath: undefined })]);
      // What a server says to starting an agent in a session it no longer has.
      await page.route('**/api/sessions/closed/resume', (route) => route.fulfill({ status: 404, json: { error: 'Session not found' } }));
      await WAYS['by its card'](page);
      await expect.poll(() => seen.asked).toEqual([{ what: MADE.what, body: { name: 'closed', agent: 'claude' } }]);
      await expect.poll(() => inFront(page)).toBe('local:back');
      await expect(list(page)).toHaveCount(0);
    });

    test('that fails on the main says so', async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed', { main: true })]);
      seen.refuse = true;
      await WAYS['by its card'](page);
      await expect(page.getByText(FAILED)).toBeVisible();
      expect(await inFront(page)).toBe('local:demo');
    });

    test('of one id on two servers brings back both', async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed')], [lost('closed')]);
      const answer = hold(seen);
      await openList(page);
      const resume = page.getByRole('button', { name: '再開', exact: true });
      await resume.nth(0).click();
      await expect.poll(() => seen.asked).toEqual([RESUMED]);
      await resume.nth(1).click();
      await expect.poll(() => seen.asked).toEqual([RESUMED, { ...RESUMED, what: RESUMED.what.replace('own', 'mac') }]);
      answer();
      await expect.poll(() => inFront(page)).toBe(`${PEER}:back`);
    });

    for (const first of ['a session that is still there', 'a conversation of the history', 'a pane in another window'] as const)
      test(`pressed after ${first} was, opens last`, async ({ page }) => {
        const quiet = session('quiet', {
          'a session that is still there': { ccSessionId: 'conversation-quiet' },
          'a conversation of the history': {},
          'a pane in another window': {
            // The card opens the pane that needs the person, which is not in the window shown.
            blocks: [
              { blockId: '%1', windowId: '@1', isActive: true, currentCommand: 'zsh' },
              { blockId: '%2', windowId: '@2', isActive: false, agent: 'codex', indicatorState: 'waiting_input' },
            ],
            windows: [{ id: '@1', label: 'one', blockCount: 1, active: true }, { id: '@2', label: 'two', blockCount: 1, active: false }],
            activeWindowId: '@1',
          },
        }[first]);
        const seen = await boot(page, [session('demo'), quiet, lost('closed')]);
        const answer = hold(seen);
        let answerFirst = () => {};
        const firstHeld = new Promise<void>((resolve) => { answerFirst = resolve; });
        let askedFirst = false;
        await page.route(/\/((sessions\/quiet|conversations\/conversation-old)\/resume|sessions\/quiet\/windows\/.*)$/, async (route) => {
          askedFirst = true;
          await firstHeld;
          return route.fulfill({ json: { sessionId: 'quiet', name: 'quiet' } });
        });
        if (first === 'a conversation of the history') {
          await fillHistory(page, 'local', 'conversation-old');
          await openList(page);
          await page.getByRole('button', { name: '履歴', exact: true }).click();
          await page.getByRole('button', { name: '再開', exact: true }).click();
        } else if (first === 'a pane in another window') {
          await openList(page);
          await page.getByRole('button', { name: /^quiet/ }).and(page.locator(':not([aria-expanded])')).click();
        } else {
          await openList(page);
          await page.getByRole('button', { name: '再開', exact: true }).first().click();
        }
        await expect.poll(() => askedFirst).toBe(true);
        await page.getByRole('button', { name: 'セッション', exact: true }).click();
        await page.getByRole('button', { name: '再開', exact: true }).last().click();
        await expect.poll(() => seen.asked).toEqual([RESUMED]);
        answerFirst();
        await expect.poll(() => inFront(page)).toBe('local:quiet');
        answer();
        await expect.poll(() => inFront(page)).toBe('local:back');
      });

    test('starts only the agent in a session that is still there', async ({ page }) => {
      const seen = await boot(page, [session('demo'), session('quiet', { ccSessionId: 'conversation-quiet' })]);
      const asked: unknown[] = [];
      await page.route('**/api/sessions/quiet/resume', (route) => {
        asked.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true } });
      });
      await WAYS['by its card'](page);
      await expect.poll(() => inFront(page)).toBe('local:quiet');
      expect(asked).toEqual([{ ccSessionId: 'conversation-quiet' }]);
      expect(seen.asked).toEqual([]);
    });
  });

test.describe('a lost session opened by its number', () => {
  // A phone's app is not told what a number opened, so the terminal is what says.
  const shown = (seen: Seen) => seen.subscribed.at(-1);

  test('is resumed and opened', async ({ page }) => {
    const seen = await boot(page, [session('demo'), lost('closed')]);
    await page.keyboard.press('Control+2');
    await expect.poll(() => seen.asked).toEqual([RESUMED]);
    await expect.poll(() => shown(seen)).toBe('own back');
    expect(seen.subscribed).not.toContain('own closed');
  });

  test('is resumed on the server it was on', async ({ page }) => {
    const seen = await boot(page, [session('demo')], [lost('closed')]);
    await expect(async () => {
      await page.keyboard.press('Control+2');
      expect(seen.asked.length).toBeGreaterThan(0);
    }).toPass();
    expect(seen.asked[0]).toEqual({ ...RESUMED, what: RESUMED.what.replace('own', 'mac') });
    await expect.poll(() => shown(seen)).toBe('mac back');
  });

  test('that cannot be resumed says so, and what was open stays', async ({ page }) => {
    const seen = await boot(page, [session('demo'), lost('closed')]);
    seen.refuse = true;
    await page.keyboard.press('Control+2');
    await expect(page.getByText('会話の再開に失敗しました')).toBeVisible();
    expect(shown(seen)).toBe('own demo');
  });

  test('does not take the place of one picked while it was coming back', async ({ page }) => {
    const seen = await boot(page, [session('demo'), lost('closed'), session('notes')]);
    const answer = hold(seen);
    await page.keyboard.press('Control+2');
    await expect.poll(() => seen.asked).toEqual([RESUMED]);
    await page.keyboard.press('Control+3');
    await expect.poll(() => shown(seen)).toBe('own notes');
    const answered = page.waitForResponse('**/resume');
    answer();
    await answered;
    await page.waitForTimeout(300);
    expect(shown(seen)).toBe('own notes');
  });

  test('pressed again while it is being made is made once', async ({ page }) => {
    const seen = await boot(page, [session('demo'), lost('closed', { currentPath: undefined })]);
    const answer = hold(seen);
    await page.keyboard.press('Control+2');
    await page.keyboard.press('Control+2');
    await expect.poll(() => seen.asked).toHaveLength(1);
    await page.waitForTimeout(300);
    answer();
    await expect.poll(() => shown(seen)).toBe('own back');
    expect(seen.asked).toHaveLength(1);
  });
});

test.describe('a number whose lost session is coming back', () => {
  const OTHER = '/home/dev/other';
  const listed = [session('demo'), lost('other', { ccSessionId: undefined, currentPath: OTHER }), lost('closed')];
  const shifted = [session('demo'), session('back'), ...listed.slice(1)];

  test('still means that session when pressed again after the list moved', async ({ page }) => {
    const seen = await boot(page, listed);
    const answer = hold(seen);
    await page.keyboard.press('Control+3');
    await expect.poll(() => seen.asked).toEqual([RESUMED]);
    seen.pushList(shifted);
    await page.waitForTimeout(300);
    await page.keyboard.press('Control+3');
    await page.waitForTimeout(300);
    answer();
    await expect.poll(() => seen.subscribed.at(-1)).toBe('own back');
    expect(seen.asked).toEqual([RESUMED]);
  });

  test('held down, does not go on to the next one', async ({ page }) => {
    const seen = await boot(page, listed);
    await page.keyboard.down('Control');
    await page.keyboard.down('3');
    await expect.poll(() => seen.subscribed.at(-1)).toBe('own back');
    seen.pushList(shifted);
    await page.waitForTimeout(300);
    await page.keyboard.down('3');
    await page.waitForTimeout(300);
    await page.keyboard.up('3');
    await page.keyboard.up('Control');
    expect(seen.asked).toEqual([RESUMED]);
    expect(seen.subscribed.at(-1)).toBe('own back');
  });
});

test('a number pressed before the list has come does not open a lost session', async ({ page }) => {
  const seen = await boot(page, [session('demo'), lost('closed')]);
  await page.evaluate(() => localStorage.setItem('hrdle-open-sessions', JSON.stringify(['local:demo', 'local:closed'])));
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.onMessage((data) => {
      const msg = JSON.parse(String(data));
      if (msg.type !== 'subscribe') return;
      seen.subscribed.push(`own ${msg.sessionId}`);
      answerSubscribe(ws, msg, ['%1']);
    });
    ws.send(JSON.stringify({ type: 'ready' }));
  });
  seen.subscribed.length = 0;
  await page.reload();
  await expect.poll(() => seen.subscribed.at(-1)).toBe('own demo');
  await page.keyboard.press('Control+2');
  await page.waitForTimeout(500);
  expect(seen.subscribed).not.toContain('own closed');
  expect(seen.asked).toEqual([]);
});

const dispatch = (page: Page, type: string, detail: object) =>
  page.evaluate(({ type, detail }) => void window.dispatchEvent(new CustomEvent(type, { detail })), { type, detail });
const pressNotification = (page: Page, sessionId = 'conversation-closed', peerId?: string) =>
  dispatch(page, NOTIFICATION_NAVIGATION_EVENT, { sessionId, peerId });
const followLink = (page: Page, workspaceId = 'closed', peerId?: string, blockId?: string, unasked?: boolean) =>
  dispatch(page, 'hrdle-open-workspace', { workspaceId, peerId, blockId, unasked });

const FROM_OUTSIDE = [
  ['a notification', pressNotification, '/?notify-session=conversation-closed&notify-peer=local', 'conversation-closed'],
  ['a link', followLink, '/?workspace=closed', 'closed'],
] as const;

for (const [name, open, address, target] of FROM_OUTSIDE)
  test.describe(`a lost session opened by ${name}`, () => {
    for (const held of ['upright', 'sideways'] as const)
      test(`is resumed and opened, held ${held}`, async ({ page }) => {
        test.skip(held === 'sideways' && !isPhone(), 'only a phone is turned');
        if (held === 'sideways') await page.setViewportSize(SIDEWAYS);
        const seen = await boot(page, [session('demo'), lost('closed')]);
        await openList(page);
        await open(page);
        await expect.poll(() => inFront(page)).toBe('local:back');
        await expect.poll(() => seen.subscribed.at(-1)).toBe('own back');
        expect(seen.asked).toEqual([RESUMED]);
        expect(seen.subscribed).not.toContain('own closed');
        await expect(list(page)).toHaveCount(0);
      });

    test('is resumed on the server it was on', async ({ page }) => {
      const seen = await boot(page, [session('demo')], [lost('closed')]);
      await open(page, target, PEER);
      await expect.poll(() => inFront(page)).toBe(`${PEER}:back`);
      await expect.poll(() => seen.subscribed.at(-1)).toBe('mac back');
      expect(seen.asked).toEqual([{ ...RESUMED, what: RESUMED.what.replace('own', 'mac') }]);
    });

    test('that starts the app is resumed once, beside what was open before', async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed')]);
      const answer = hold(seen);
      seen.subscribed.length = 0;
      await page.goto(address);
      await expect.poll(() => seen.asked).toEqual([RESUMED]);
      await expect.poll(() => seen.subscribed.at(-1)).toBe('own demo');
      seen.pushList();
      seen.pushList();
      await page.waitForTimeout(300);
      answer();
      await expect.poll(() => inFront(page)).toBe('local:back');
      await expect.poll(() => seen.subscribed.at(-1)).toBe('own back');
      expect(seen.asked).toEqual([RESUMED]);
      expect(seen.subscribed).not.toContain('own closed');
      expect(new URL(page.url()).search).toBe('');
    });

    test('is resumed once however often the list comes', async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed', { currentPath: undefined })]);
      const answer = hold(seen);
      await open(page, 'closed');
      await expect.poll(() => seen.asked).toHaveLength(1);
      seen.pushList();
      await open(page, 'closed');
      seen.pushList();
      await page.waitForTimeout(300);
      answer();
      await expect.poll(() => inFront(page)).toBe('local:back');
      expect(seen.asked).toHaveLength(1);
    });

    test('that cannot be resumed says so, and what was open stays', async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed')]);
      seen.refuse = true;
      await open(page);
      await expect(page.getByText('会話の再開に失敗しました')).toBeVisible();
      expect(await inFront(page)).toBe('local:demo');
      expect(seen.subscribed.at(-1)).toBe('own demo');
      seen.pushList();
      await page.waitForTimeout(300);
      expect(seen.asked).toEqual([RESUMED]);
    });

    test('does not take the place of one picked while it was coming back', async ({ page }) => {
      const seen = await boot(page, [session('demo'), session('notes'), lost('closed')]);
      const answer = hold(seen);
      await open(page);
      await expect.poll(() => seen.asked).toEqual([RESUMED]);
      await openList(page);
      await page.getByRole('button', { name: /^notes/ }).and(page.locator(':not([aria-expanded])')).click();
      await expect.poll(() => inFront(page)).toBe('local:notes');
      await openList(page);
      const answered = page.waitForResponse('**/resume');
      answer();
      await answered;
      await page.waitForTimeout(300);
      expect(await inFront(page)).toBe('local:notes');
      await expect(list(page)).toBeVisible();
    });

    test('still opens when the screen follows a moved block meanwhile', async ({ page }) => {
      const seen = await boot(page, [session('demo'), session('notes'), lost('closed')]);
      const answer = hold(seen);
      await open(page);
      await expect.poll(() => seen.asked).toEqual([RESUMED]);
      await followLink(page, 'notes', undefined, '%1', true);
      await expect.poll(() => inFront(page)).toBe('local:notes');
      answer();
      await expect.poll(() => inFront(page)).toBe('local:back');
    });

    test('that is in no list resumes nothing', async ({ page }) => {
      const seen = await boot(page, [session('demo'), lost('closed')]);
      await open(page, 'long-gone');
      seen.pushList();
      await page.waitForTimeout(500);
      expect(seen.asked).toEqual([]);
      expect(await inFront(page)).toBe('local:demo');
    });
  });

test('a lost session a notification starts the app for goes before a main just switched on, which opens the next time', async ({ page }) => {
  const seen = await boot(page, [session('demo'), session('home', { main: true }), lost('closed')]);
  const answer = hold(seen);
  const main = { available: true, enabled: true, enabledAt: at, workspaceId: 'home', folder: '~/main' };
  await page.route(/\/api\/main$/, async (route) => {
    await expect.poll(() => seen.asked).toEqual([RESUMED]);
    await route.fulfill({ json: main });
  });
  seen.subscribed.length = 0;
  await page.goto('/?notify-session=conversation-closed');
  await expect.poll(() => seen.subscribed.at(-1)).toBe('own demo');
  answer();
  await expect.poll(() => inFront(page)).toBe('local:back');
  expect(seen.subscribed).not.toContain('own home');
  await page.goto('/');
  await expect.poll(() => seen.subscribed.at(-1)).toBe('own home');
});

test("another server's lost session a notification starts the app for is not joined by a first session here", async ({ page }) => {
  const seen = await boot(page, [session('demo')], [lost('closed')]);
  const answer = hold(seen);
  let given = 0;
  await page.route(/\/api\/sessions(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await expect.poll(() => seen.asked.length).toBeGreaterThan(0);
    await route.fulfill({ json: { sessions: [] } });
    given += 1;
  });
  await page.goto(`/?notify-session=conversation-closed&notify-peer=${PEER}`);
  await expect.poll(() => given).toBeGreaterThan(1);
  await page.waitForTimeout(500);
  answer();
  await expect.poll(() => inFront(page)).toBe(`${PEER}:back`);
  expect(seen.asked).toEqual([{ ...RESUMED, what: RESUMED.what.replace('own', 'mac') }]);
});

test('one lost session picked from the history while a notification brings back another is what counts as picked', async ({ page }) => {
  const seen = await boot(page, [session('demo'), lost('other', { ccSessionId: 'conversation-other' }), lost('closed')]);
  let answerOther = () => {};
  const other = new Promise<void>((resolve) => { answerOther = resolve; });
  await page.route('**/api/conversations/conversation-other/resume', async (route) => {
    await other;
    await route.fulfill({ json: { sessionId: 'other-back', name: 'other-back' } });
  });
  seen.refuse = true;
  await pressNotification(page, 'conversation-other');
  await goFromHistory(page);
  await expect.poll(() => seen.asked).toEqual([RESUMED]);
  const answered = page.waitForResponse('**/conversation-other/resume');
  answerOther();
  await answered;
  await page.waitForTimeout(300);
  expect(await inFront(page)).toBe('local:demo');
});

test('a notification goes to the session its conversation was resumed in, not to the lost one', async ({ page }) => {
  const live = session('notes', { agent: 'claude', ccSessionId: 'conversation-closed' });
  const seen = await boot(page, [session('demo'), lost('closed'), live]);
  await pressNotification(page);
  await expect.poll(() => inFront(page)).toBe('local:notes');
  expect(seen.asked).toEqual([]);
});

test('a notification for a lost session that was open waits for the list to say it still is', async ({ page }) => {
  const sessions = [session('demo'), lost('closed')];
  const seen = await boot(page, sessions);
  await page.evaluate(() => localStorage.setItem('hrdle-open-sessions', JSON.stringify(['local:demo', 'local:closed'])));
  // The first load still finds it lost; the list has it running again since.
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ type: 'ready' }));
    setTimeout(() => ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [session('demo'), session('closed', { ccSessionId: 'conversation-closed' })] })), 1500);
  });
  await page.goto('/?notify-session=conversation-closed');
  await expect.poll(() => inFront(page)).toBe('local:closed');
  expect(seen.asked).toEqual([]);
});

test('a block taken back to a session the list still has as lost is followed there, with nothing resumed', async ({ page }) => {
  const seen = await boot(page, [session('demo'), lost('closed')]);
  await followLink(page, 'closed', undefined, '%1');
  await expect.poll(() => seen.subscribed.at(-1)).toBe('own closed');
  expect(seen.asked).toEqual([]);
});

test.describe('a lost session with no conversation to go by, asked for in one way after another', () => {
  const inList = (press: (page: Page) => Promise<void>) => async (page: Page) => {
    if ((await list(page).count()) === 0) await openList(page);
    await press(page);
  };
  const ENTRIES: Record<string, (page: Page) => Promise<void>> = {
    'its number': (page) => page.keyboard.press('Control+2'),
    'a notification': (page) => pressNotification(page),
    'a link': async (page) => {
      await followLink(page);
      // A tablet's list closes at once, and the next way in may have to open it again.
      if (!isPhone()) await expect(list(page)).toHaveCount(0);
    },
    'the history': inList(pressGo),
    'its card': inList(pressResume),
  };

  for (const first of Object.keys(ENTRIES)) {
    const askEveryWay = async (page: Page, seen: Seen) => {
      await fillHistory(page);
      await ENTRIES[first](page);
      await expect.poll(() => seen.asked).toEqual([MADE]);
      for (const [name, ask] of Object.entries(ENTRIES)) if (name !== first) await ask(page);
      await page.waitForTimeout(300);
    };

    test(`first by ${first}, is made once and opened`, async ({ page }) => {
      const seen = await boot(page, [session('demo'), withoutConversation()]);
      const answer = hold(seen);
      await askEveryWay(page, seen);
      answer();
      await expect.poll(() => seen.subscribed.at(-1)).toBe('own back');
      await page.waitForTimeout(300);
      expect(seen.asked).toEqual([MADE]);
    });

    test(`first by ${first}, says once that it failed`, async ({ page }) => {
      const seen = await boot(page, [session('demo'), withoutConversation()]);
      seen.refuse = true;
      const answer = hold(seen);
      await askEveryWay(page, seen);
      answer();
      await expect(page.getByText(FAILED).first()).toBeVisible();
      await page.waitForTimeout(300);
      await expect(page.getByText(FAILED)).toHaveCount(1);
      expect(seen.asked).toEqual([MADE]);
      expect(seen.subscribed.at(-1)).toBe('own demo');
    });
  }
});
