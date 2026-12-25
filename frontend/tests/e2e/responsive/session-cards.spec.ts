import { expect, type Locator, type Page, test } from '@playwright/test';
import { boardSwitch, bootApp } from './fixtures';

/**
 * The cards of the session list: what a closed one says in three lines, what
 * opens what, and that a phone - which shows one pane at a time - lists panes
 * flat where a wider screen draws how a window is split.
 */

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const block = (n: number) => `block:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const win = (n: number) => `window:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const base = { createdAt: ago(600), lastAccessedAt: ago(1), state: 'idle' };

const SESSIONS = [
  {
    ...base,
    id: 'split',
    name: '年賀メガデモの仕上げ',
    currentPath: '/home/dev/repos/newyear-2027',
    theme: 'amber',
    agent: 'claude',
    activeWindowId: win(1),
    windows: [
      { id: win(1), label: '1', blockCount: 3, active: true },
      { id: win(2), label: 'codex-crane', blockCount: 1, active: false },
    ],
    blocks: [
      {
        blockId: block(1), windowId: win(1), isActive: true, agent: 'claude', indicatorState: 'processing',
        area: { x: 0, y: 0, w: 0.5, h: 1 }, bridgeSessionId: 'bridge',
        reply: { text: '鶴の動きを直しています', at: ago(0) },
        metrics: { contextPercent: 7, memoryRssBytes: 797e6, model: 'claude-opus-5-5' },
      },
      {
        blockId: block(2), windowId: win(1), isActive: false, agent: 'codex', indicatorState: 'waiting_input',
        area: { x: 0.5, y: 0, w: 0.5, h: 0.5 },
        recap: 'この変更を本番に反映しますか？ 反映すると、[公開中のページ](https://example.com/)が**すぐに**切り替わります。', recapAt: ago(2),
        metrics: { contextPercent: 29, memoryRssBytes: 49e6, model: 'gpt-6.3-astra' },
      },
      {
        blockId: block(3), windowId: win(1), isActive: false, currentCommand: 'npm', indicatorState: 'idle',
        area: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
      },
      {
        blockId: block(4), windowId: win(2), isActive: false, agent: 'codex', indicatorState: 'completed',
        recap: '雲海の場面の確認が終わりました', recapAt: ago(60),
        metrics: { contextPercent: 12, memoryRssBytes: 47e6, model: 'gpt-6.3-astra' },
      },
    ],
  },
  {
    ...base,
    id: 'single',
    name: 'マイクボタンのリリース',
    currentPath: '/home/dev/repos/hrdle-wt/chat-mic',
    agent: 'claude',
    indicatorState: 'waiting_input',
    waitingToolName: 'Bash',
    ccSessionId: 'sess-b',
    bridgeSessionId: 'bridge-b',
    metrics: { contextPercent: 86, memoryRssBytes: 640e6, model: 'claude-opus-5-5' },
    blocks: [
      {
        blockId: block(5), windowId: win(3), isActive: true, agent: 'claude', agentSessionId: 'sess-b',
        indicatorState: 'waiting_input', statusSince: ago(3), asking: 'git push origin release を実行してよいですか？',
      },
    ],
  },
  {
    ...base,
    id: 'windows',
    name: '低画質の鳥居の場面を本番展開',
    currentPath: '/home/dev/repos/newyear-2027',
    agent: 'claude',
    activeWindowId: win(4),
    windows: [
      { id: win(4), label: '1', blockCount: 1, active: true },
      { id: win(5), label: 'codex-crane', blockCount: 1, active: false },
    ],
    blocks: [
      {
        blockId: block(6), windowId: win(4), isActive: true, agent: 'claude', indicatorState: 'completed', bridgeSessionId: 'bridge-c',
        reply: { text: '依頼を Codex に渡しました', at: ago(120) },
        metrics: { contextPercent: 7, memoryRssBytes: 797e6, model: 'claude-opus-5-5' },
      },
      {
        blockId: block(7), windowId: win(5), isActive: false, agent: 'codex', indicatorState: 'completed', unseen: true,
        recap: 'コミット・プッシュ・本番リリースが完了しました。 **[本番サイトを開く](https://example.com/)**', recapAt: ago(10),
        metrics: { contextPercent: 29, memoryRssBytes: 49e6, model: 'gpt-6.3-astra' },
      },
    ],
  },
  {
    ...base,
    id: 'many',
    name: 'とても長い名前のセッションで一覧の幅に収まらないものを最後まで読めるか確かめる',
    currentPath: '/home/dev/a/very/long/path/that/does/not/fit/in/the/card',
    agent: 'antigravity',
    blocks: ['antigravity', 'sakana', 'opencode', 'hermes', 'claude', 'codex'].map((agent, i) => ({
      blockId: block(20 + i), windowId: win(6), isActive: i === 0, agent, indicatorState: i === 5 ? 'processing' : 'completed',
      recap: 'session_list_item を見直しました', recapAt: ago(i + 1),
      metrics: { contextPercent: 91, memoryRssBytes: 1e8, model: 'some-model' },
    })),
  },
  {
    ...base,
    id: 'prompted',
    name: 'glass-news',
    currentPath: '/home/dev/repos/glass-news',
    agent: 'claude',
    ccSessionId: 'sess-e',
    ccFirstPrompt: '非公開で作ってプッシュしてください',
    metrics: { contextPercent: 18, memoryRssBytes: 161e6, model: 'claude-opus-5-5' },
    blocks: [{ blockId: block(8), windowId: win(7), isActive: true, agent: 'claude', agentSessionId: 'sess-e', indicatorState: 'completed' }],
  },
  {
    ...base,
    id: 'stopped',
    name: '家計の集計',
    currentPath: '/home/dev/repos/kakei',
    currentCommand: 'zsh',
    ccSessionId: 'sess-f',
    blocks: [{ blockId: block(9), windowId: win(8), isActive: true, currentCommand: 'zsh', indicatorState: 'idle' }],
  },
  { ...base, id: 'lost', name: '古い実験', state: 'lost', currentPath: '/home/dev/lab', agent: 'codex', agentSessionId: 'old' },
];

const PEER_SESSIONS = [
  {
    ...base,
    id: 'peer',
    name: '写真の整理',
    currentPath: '/Users/dev/photos',
    agent: 'sakana',
    ccRecap: '重複した写真を探しています',
    ccRecapAt: ago(1),
    metrics: { contextPercent: 20, memoryRssBytes: 20e6, model: 'fugu-max' },
    blocks: [{ blockId: block(30), windowId: win(9), isActive: true, agent: 'sakana', indicatorState: 'processing' }],
  },
];

const isPhone = () => test.info().project.name === 'responsive-mobile';

async function openList(page: Page): Promise<void> {
  await bootApp(page, { sessions: SESSIONS, peerSessions: PEER_SESSIONS });
  await page.locator('[data-onboarding="session-list"]').first().click();
  await expect(page.getByRole('button', { name: 'セッション', exact: true })).toBeVisible();
}

const toggle = (page: Page, name: string) => page.getByRole('button', { name: `${name} の詳細を開く` });
// On the list: its view switch, which a phone draws as one button naming the other view.
const listed = (page: Page) => page.getByRole('button', { name: /^(リスト|(ボード|リスト)に切り替える)$/ });
const body = (page: Page, text: string | RegExp) =>
  page.getByRole('button', { name: text }).and(page.locator(':not([aria-expanded])'));

async function height(locator: Locator): Promise<number> {
  return (await locator.boundingBox())?.height ?? 0;
}

test.describe('session cards', () => {
  test('a closed card says whose turn it is, in words free of Markdown', async ({ page }) => {
    await openList(page);
    const split = body(page, /^年賀メガデモの仕上げ ./);
    await expect(split).toContainText('Needs you');
    // The pane working beside the one that asks is counted, not dropped.
    await expect(split).toContainText('Working 1');
    await expect(split).toContainText('反映すると、公開中のページがすぐに切り替わります。');
    await expect(split).not.toContainText('gpt-6.3-astra');

    const single = body(page, /^マイクボタンのリリース/);
    await expect(single).toContainText('Needs you');
    await expect(single).toContainText('許可');
    await expect(single).toContainText('git push origin release を実行してよいですか？');
    await expect(single).toContainText('ctx 86%');

    await expect(body(page, /^写真の整理/)).toContainText('mac-mini');
  });

  test('many agents with long names stay on one line', async ({ page }) => {
    await openList(page);
    const many = body(page, /^とても長い名前/);
    // Padding, a title, one line of words and one of names.
    expect(await height(many)).toBeLessThan(104);
    await expect(many).toContainText(isPhone() ? '+5' : '+3');
    await expect(many).toContainText('Codex');
    const card = await many.boundingBox();
    const time = await many.getByText(/分前$/).boundingBox();
    expect((time?.x ?? 0) + (time?.width ?? 0)).toBeLessThanOrEqual((card?.x ?? 0) + (card?.width ?? 0));
  });

  test('every row names its folder on one line, on the list and on the board', async ({ page }) => {
    // The narrowest phone in common use.
    if (isPhone()) await page.setViewportSize({ width: 360, height: 740 });
    await openList(page);
    const expected: Array<[string, string]> = [
      ['年賀メガデモの仕上げ', 'repos/newyear-2027'],
      ['マイクボタンのリリース', 'hrdle-wt/chat-mic'],
      ['低画質の鳥居の場面を本番展開', 'repos/newyear-2027'],
      ['とても長い名前', 'the/card'],
      ['家計の集計', 'repos/kakei'],
      ['写真の整理', '~/photos'],
    ];
    const check = async (row: Locator, folder: string) => {
      const shown = row.locator('[data-work-folder]');
      await expect(shown).toHaveText(folder);
      const fit = await shown.evaluate((el) => {
        const leaf = el.lastElementChild as HTMLElement;
        const line = el.parentElement as HTMLElement;
        return {
          leafWhole: leaf.scrollWidth <= leaf.clientWidth,
          oneLine: line.getBoundingClientRect().height < 26,
          inside: el.getBoundingClientRect().right <= line.getBoundingClientRect().right + 0.5,
        };
      });
      expect(fit, folder).toEqual({ leafWhole: true, oneLine: true, inside: true });
    };
    for (const [title, folder] of expected) await check(body(page, new RegExp(`^${title}`)), folder);
    await boardSwitch(page).click();
    for (const [title, folder] of expected) {
      await check(page.locator('[data-board-row]').filter({ hasText: title }), folder);
    }
  });

  test('the arrow opens and closes, the body opens the pane that speaks', async ({ page }) => {
    await openList(page);
    const arrow = toggle(page, '低画質の鳥居の場面を本番展開');
    const box = await arrow.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);

    await arrow.click();
    await expect(listed(page)).toBeVisible();
    await expect(body(page, /^Codex.*codex-crane/)).toBeVisible();
    await page.getByRole('button', { name: /の詳細をたたむ$/ }).click();
    await expect(body(page, /^Codex.*codex-crane/)).toHaveCount(0);

    // The finished Codex speaks for this card and sits in the other window.
    const switched = page.waitForRequest(
      (r) => r.method() === 'PATCH' && decodeURIComponent(r.url()).endsWith(`/windows/${win(5)}`),
    );
    await body(page, /^低画質の鳥居の場面を本番展開/).click();
    await switched;
    await expect(listed(page)).toBeHidden();
  });

  test('a window that cannot be switched to leaves the list up and says so', async ({ page }) => {
    await openList(page);
    await page.route('**/windows/**', (route) => route.fulfill({ status: 500, body: '{}' }));
    await body(page, /^低画質の鳥居の場面を本番展開/).click();
    await expect(page.getByRole('alert')).toContainText('切り替えられませんでした');
    await expect(listed(page)).toBeVisible();
  });

  test('closing a window with several panes names them and asks first', async ({ page }) => {
    await openList(page);
    const closed: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'DELETE') closed.push(decodeURIComponent(r.url()));
    });
    await toggle(page, '年賀メガデモの仕上げ').click();
    const menu = page.getByRole('dialog');
    await body(page, /^シェル/).click({ button: 'right' });
    await menu.getByRole('button', { name: 'ウィンドウごと閉じる（3 ペイン）' }).click();
    await expect(menu.getByRole('listitem')).toHaveText([/Claude.*Working/, /Codex.*Needs you/, /シェル/]);
    await menu.getByRole('button', { name: 'キャンセル' }).click();
    await expect(menu).toHaveCount(0);
    expect(closed).toEqual([]);

    await body(page, /^シェル/).click({ button: 'right' });
    await menu.getByRole('button', { name: 'ウィンドウごと閉じる（3 ペイン）' }).click();
    await menu.getByRole('button', { name: '3 ペインを閉じる' }).click();
    await expect(menu).toHaveCount(0);
    expect(closed).toEqual([expect.stringContaining(`/windows/${win(1)}`)]);
  });

  test('a window with one pane closes without asking again', async ({ page }) => {
    await openList(page);
    await toggle(page, '年賀メガデモの仕上げ').click();
    const closed = page.waitForRequest((r) => r.method() === 'DELETE');
    await body(page, /^Codex.*codex-crane/).click({ button: 'right' });
    await page.getByRole('button', { name: 'ウィンドウごと閉じる（1 ペイン）' }).click();
    expect(decodeURIComponent((await closed).url())).toContain(`/windows/${win(2)}`);
  });

  test('the only pane of a session cannot be closed from its row', async ({ page }) => {
    await openList(page);
    await toggle(page, 'glass-news').click();
    await body(page, /^Claude Opus 5\.5/).click({ button: 'right' });
    const menu = page.getByRole('dialog');
    await expect(menu).toContainText('セッションに残る最後のペインです');
    await expect(menu.getByRole('button', { name: 'このペインを閉じる' })).toHaveCount(0);
  });

  test('a search finds the words as the card shows them', async ({ page }) => {
    await openList(page);
    if (isPhone()) await page.getByRole('button', { name: '検索' }).click();
    await page.getByPlaceholder('セッション…').filter({ visible: true }).fill('公開中のページがすぐに');
    await expect(body(page, /^年賀メガデモの仕上げ ./)).toBeVisible();
    await expect(body(page, /^glass-news/)).toHaveCount(0);
  });

  test('a card left open is open on the way back from its pane', async ({ page }) => {
    await openList(page);
    await toggle(page, '低画質の鳥居の場面を本番展開').click();
    await body(page, /^Claude Opus 5\.5/).click();
    await expect(listed(page)).toBeHidden();
    await page.locator('[data-onboarding="session-list"]').first().click();
    await expect(body(page, /^Codex.*codex-crane/)).toBeVisible();
  });

  test('a split is drawn only where several panes are on screen at once', async ({ page }) => {
    await openList(page);
    await toggle(page, '年賀メガデモの仕上げ').click();
    const shell = body(page, /^シェル/);
    await expect(shell).toContainText('npm');
    const row = shell.locator('xpath=ancestor::div[contains(@class,"relative")][1]');
    await expect(row.locator('svg rect')).toHaveCount(isPhone() ? 0 : 3);

    const app = page.getByRole('button', { name: 'Claudeアプリで開く' }).and(page.locator(':not([title])'));
    expect(await height(app)).toBeGreaterThanOrEqual(44);
    await expect(body(page, /^Claude Opus 5\.5/)).toHaveAttribute('aria-current', 'true');
  });

  test('holding a row offers to close its pane or its whole window', async ({ page }) => {
    await openList(page);
    await toggle(page, '年賀メガデモの仕上げ').click();
    await body(page, /^シェル/).click({ button: 'right' });
    const menu = page.getByRole('dialog');
    await expect(menu).toContainText('年賀メガデモの仕上げ');
    await expect(menu.getByRole('button', { name: 'このペインを閉じる' })).toBeVisible();
    await expect(menu.getByRole('button', { name: 'ウィンドウごと閉じる（3 ペイン）' })).toBeVisible();
    await menu.getByRole('button', { name: 'キャンセル' }).click();
    await expect(menu).toHaveCount(0);
    await expect(listed(page)).toBeVisible();
  });

  test('a lost session is deleted only once that is confirmed', async ({ page }) => {
    await openList(page);
    let deleted = 0;
    page.on('request', (r) => {
      if (r.method() === 'DELETE') deleted++;
    });
    await page.getByRole('button', { name: '削除', exact: true }).click();
    await expect(page.getByText('古い実験 を削除しますか？')).toBeVisible();
    expect(deleted).toBe(0);
    await page.getByRole('button', { name: '削除', exact: true }).last().click();
    await expect.poll(() => deleted).toBe(1);
  });

  test('a board row says what the card says and opens the same pane, in its window', async ({ page }) => {
    await openList(page);
    await boardSwitch(page).click();
    const row = page.locator('[data-board-row]').filter({ hasText: '年賀メガデモの仕上げ' });
    // The question the list's card leads with, not the recap of another pane.
    await expect(row).toContainText('この変更を本番に反映しますか？');
    await expect(row).toContainText('Working 1');

    const switched = page.waitForRequest(
      (r) => r.method() === 'PATCH' && decodeURIComponent(r.url()).endsWith(`/windows/${win(5)}`),
    );
    await page.locator('[data-board-row]').filter({ hasText: '低画質の鳥居の場面を本番展開' }).click();
    await switched;
  });

  test('a waiting lamp holds still, and a reduced-motion screen stops the sweep', async ({ page }) => {
    await openList(page);
    const animations = (selector: string) =>
      page.evaluate(
        (sel) => Array.from(document.querySelectorAll(sel)).map((el) => el.getAnimations({ subtree: true }).length),
        selector,
      );
    const waiting = await animations('[data-lamp="needsYou"]');
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((n) => n === 0)).toBe(true);
    expect((await animations('[data-lamp="working"]')).some((n) => n > 0)).toBe(true);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(async () => (await animations('[data-lamp]')).every((n) => n === 0)).toBe(true);
  });

  test('a server that stops answering is said above the list, and the last state holds still', async ({ page }) => {
    const network = { down: false };
    await bootApp(page, { sessions: SESSIONS, peerSessions: PEER_SESSIONS, network });
    await page.locator('[data-onboarding="session-list"]').first().click();
    await expect(page.locator('[data-lamp="working"][data-scan]').first()).toBeAttached();
    network.down = true;
    await expect(page.getByRole('alert').filter({ hasText: 'サーバーに接続できません' })).toContainText(
      'のままです。再接続しています',
      { timeout: 20_000 },
    );
    // Still drawn, in the state last reported, but no longer sweeping.
    await expect(page.locator('[data-lamp="working"]').first()).toBeAttached();
    await expect(page.locator('[data-lamp="working"][data-scan]')).toHaveCount(0);
  });

  test('counts every pane and never runs into the time, and a board row keeps its title', async ({ page }) => {
    await openList(page);
    const card = body(page, /^年賀メガデモの仕上げ ./);
    // The lead's own waiting pane is in the count, not one short.
    await expect(card).toContainText('Needs you 1');
    const boxes = await card.evaluate((el) => {
      const rect = (n: Element) => n.getBoundingClientRect();
      const spans = Array.from(el.querySelectorAll('span'));
      const time = spans.find((n) => /分前|今$/.test(n.textContent ?? '') && n.children.length === 0);
      const counts = spans.filter((n) => /^(Needs you|Working|Done · unseen|Idle) \d+$/.test(n.textContent ?? ''));
      return { time: time && rect(time).toJSON(), counts: counts.map((n) => rect(n).toJSON()) };
    });
    expect(boxes.time).toBeTruthy();
    for (const c of boxes.counts) {
      const t = boxes.time!;
      const overlap = c.left < t.right && t.left < c.right && c.top < t.bottom && t.top < c.bottom;
      expect(overlap).toBe(false);
    }

    await boardSwitch(page).click();
    const title = page.locator('[data-board-row]').filter({ hasText: '年賀メガデモの仕上げ' }).locator('span.truncate').first();
    const fits = await title.evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(fits).toBe(true);
  });
});
