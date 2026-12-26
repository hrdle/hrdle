import { type Locator, type Page, expect, test } from '@playwright/test';
import { FLAG_CURSOR_VISIBLE, FLAG_KEYFRAME, MSG_FRAME, SEG_NARROW, SEG_WIDE, Writer } from '../../../../shared/cellwire';
import { answerSubscribe, bootApp, openChatView } from './fixtures';

/**
 * A commit waits for the conversion of its reading, whichever key makes it, and
 * Enter flicked left takes the last one back. Backspace flicked left deletes by
 * the word, and the dakuten key's flicks put a mark on directly.
 */

const SELF_TEST = { reading: 'きょうはいいてんきですね', expect: '今日はいい天気ですね' };
const WORDS: Record<string, string> = { [SELF_TEST.reading]: SELF_TEST.expect, かな: '仮名', さか: '坂', はな: '❤️' };
const CONVERT_MS = 250;

const PANES = ['%1', '%2'].map((blockId, i) => ({
  id: `demo${i}`,
  name: `demo${i}`,
  instanceId: `demo-${i}`,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastAccessedAt: '2026-01-01T00:00:00.000Z',
  state: 'idle',
  currentPath: '/home/dev/project',
  theme: 'default',
  blocks: [{ blockId, isActive: true, agent: 'claude', currentCommand: 'claude', currentPath: '/home/dev/project' }],
}));

const TRAVEL = { left: [-30, 0], up: [0, -30], right: [30, 0], down: [0, 30] } as const;

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const named = (page: Page, name: string) => kb(page).getByRole('button', { name, exact: true });
const kana = (page: Page, face: string) => kb(page).locator('button').filter({ hasText: new RegExp(`^${face}$`) }).first();
const enter = (page: Page) => named(page, '確定・送信');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');
const composing = (page: Page, reading: string) => page.locator('[data-testid=preedit], [data-composing-text]').filter({ hasText: new RegExp(`^${reading}$`) });

async function flick(page: Page, key: Locator, to: keyof typeof TRAVEL, held?: () => Promise<unknown>) {
  const box = await key.boundingBox();
  if (!box) throw new Error('the key is not on screen');
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + TRAVEL[to][0], y + TRAVEL[to][1], { steps: 3 });
  await held?.();
  await page.mouse.up();
}

/** Presses keys in one go, as fast as fingers that do not wait. */
async function burst(page: Page, keys: Locator[]) {
  const handles = await Promise.all(keys.map((k) => k.elementHandle()));
  await page.evaluate((els) => {
    for (const el of els) {
      const r = (el as Element).getBoundingClientRect();
      const at = { pointerId: 9, pointerType: 'touch', bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
      el?.dispatchEvent(new PointerEvent('pointerdown', at));
      el?.dispatchEvent(new PointerEvent('pointerup', at));
    }
  }, handles);
}

async function convertsSlowly(page: Page) {
  await page.route('**/api/keyboard/convert', async (route) => {
    const { reading } = route.request().postDataJSON() as { reading: string };
    if (reading !== SELF_TEST.reading) await new Promise((r) => setTimeout(r, CONVERT_MS));
    await route.fulfill({ json: { candidates: WORDS[reading] ? [WORDS[reading]] : [] } });
  });
}

test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name === 'responsive-pc', 'touch screens only');
  await page.addInitScript(() => {
    localStorage.setItem('hrdle-language', 'ja');
    localStorage.setItem('hrdle-floating-keyboard-visible', 'true');
  });
});

test.describe('in a field', () => {
  test.beforeEach(async ({ page }) => {
    await bootApp(page, { withAgentPane: true });
    await convertsSlowly(page);
    await openChatView(page);
    await draft(page).click();
    await expect(kb(page)).toBeVisible();
    // The first conversion also settles which engine answers.
    await kana(page, 'か').click();
    await kana(page, 'な').click();
    await expect(kb(page).getByRole('button', { name: '仮名', exact: true })).toBeVisible();
    await named(page, '削除').click();
    await named(page, '削除').click();
  });

  test('a mark typed before the conversion is back waits for it, and the rest keeps its order', async ({ page }) => {
    await burst(page, [kana(page, 'か'), kana(page, 'な'), kana(page, '、'), kana(page, 'さ'), kana(page, 'か'), kana(page, '、')]);
    await expect(draft(page)).toHaveValue('仮名、坂、');
  });

  test('the switch to letters waits too, and shows them at once', async ({ page }) => {
    await burst(page, [kana(page, 'か'), kana(page, 'な'), named(page, 'かなと英字の切り替え')]);
    await expect(kb(page).locator('button').filter({ hasText: /^abc/ }).first()).toBeVisible();
    await expect(draft(page)).toHaveValue('');
    await kb(page).locator('button').filter({ hasText: /^abc/ }).first().click();
    await expect(draft(page)).toHaveValue('仮名a');
  });

  test('the system key waits, then hands the field over', async ({ page }) => {
    await burst(page, [kana(page, 'か'), kana(page, 'な'), named(page, 'OS のキーボード')]);
    await expect(kb(page)).toHaveCount(0);
    await expect(draft(page)).toHaveValue('仮名');
    await expect(draft(page)).toBeFocused();
  });

  test('a press outside the keyboard writes what waits before it does anything', async ({ page }) => {
    await burst(page, [kana(page, 'か'), kana(page, 'な'), kana(page, '、')]);
    await page.mouse.click(5, 5);
    expect(await draft(page).inputValue()).toBe('かな、');
    await page.waitForTimeout(CONVERT_MS * 2);
    await expect(draft(page)).toHaveValue('かな、');
  });

  test('the keys say what they will do once the wait is over', async ({ page }) => {
    await burst(page, [kana(page, 'さ'), kana(page, 'か')]);
    await expect(named(page, '空白')).toHaveText('次候補');
    await burst(page, [kana(page, '、')]);
    await expect(named(page, '空白')).toHaveText('空白');
    await expect(named(page, '削除')).toHaveText('←1語');
    await expect(draft(page)).toHaveValue('坂、');
  });

  test('a field that loses the focus keeps what waited, and does not take the focus back', async ({ page }) => {
    await burst(page, [kana(page, 'か'), kana(page, 'な'), kana(page, '、')]);
    const after = await draft(page).evaluate((el: HTMLTextAreaElement) => {
      el.blur();
      return { value: el.value, focused: document.activeElement === el };
    });
    expect(after).toEqual({ value: 'かな、', focused: false });
  });

  for (const [name, send] of [
    ['the send button', (page: Page) => page.getByRole('button', { name: '送信', exact: true }).dblclick()],
    ['Enter', async (page: Page) => burst(page, [enter(page), enter(page)])],
  ] as const) {
    test(`${name} pressed while a word converts sends it converted, once`, async ({ page }) => {
      const prompts: string[] = [];
      await page.route('**/prompt', async (route) => {
        prompts.push(route.request().postDataJSON().text);
        await route.fulfill({ json: { ok: true } });
      });
      await burst(page, [kana(page, 'か'), kana(page, 'な'), kana(page, '、')]);
      await send(page);
      await expect.poll(() => prompts).toEqual(['仮名、']);
      await page.waitForTimeout(CONVERT_MS * 2);
      expect(prompts).toEqual(['仮名、']);
      await expect(draft(page)).toHaveValue('');
    });
  }

  test('what is typed behind the Enter that sends starts the next message', async ({ page }) => {
    const prompts: string[] = [];
    await page.route('**/prompt', async (route) => {
      prompts.push(route.request().postDataJSON().text);
      await route.fulfill({ json: { ok: true } });
    });
    await burst(page, [kana(page, 'か'), kana(page, 'な'), kana(page, '、'), enter(page), kana(page, '、')]);
    await expect.poll(() => prompts).toEqual(['仮名、']);
    await expect(draft(page)).toHaveValue('、');
  });

  test('the send button commits the word being composed, after what is there', async ({ page }) => {
    const prompts: string[] = [];
    await page.route('**/prompt', async (route) => {
      prompts.push(route.request().postDataJSON().text);
      await route.fulfill({ json: { ok: true } });
    });
    await draft(page).fill('はい、');
    await burst(page, [kana(page, 'か'), kana(page, 'な')]);
    await page.getByRole('button', { name: '送信', exact: true }).click();
    await expect.poll(() => prompts).toEqual(['はい、仮名']);
  });

  test('Enter flicked left takes the last commit back, with its candidates', async ({ page }) => {
    await kana(page, 'さ').click();
    await kana(page, '、').click();
    await expect(draft(page)).toHaveValue('さ、');
    await kana(page, 'か').click();
    await kana(page, 'な').click();
    await enter(page).click();
    await expect(draft(page)).toHaveValue('さ、仮名');
    const guide = page.getByTestId('flick-pop');
    await flick(page, enter(page), 'left', () => expect(guide.locator('[data-on]')).toHaveText('戻す'));
    await expect(draft(page)).toHaveValue('さ、');
    await expect(composing(page, 'かな')).toBeVisible();
    await expect(kb(page).getByRole('button', { name: '仮名', exact: true })).toBeVisible();
    // While composing there is nothing to take back.
    await flick(page, enter(page), 'left');
    await expect(composing(page, 'かな')).toBeVisible();
    await kb(page).getByRole('button', { name: 'カナ', exact: true }).click();
    await expect(draft(page)).toHaveValue('さ、カナ');
  });

  test('once the field or its caret has changed, nothing is taken back and nothing is sent', async ({ page }) => {
    await kana(page, 'か').click();
    await kana(page, 'な').click();
    await enter(page).click();
    await expect(draft(page)).toHaveValue('仮名');
    await draft(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 1));
    await flick(page, enter(page), 'left');
    await expect(draft(page)).toHaveValue('仮名');
    await draft(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 2));
    await kana(page, '、').click();
    await flick(page, enter(page), 'left');
    await expect(draft(page)).toHaveValue('仮名、');
    await expect(composing(page, 'かな')).toHaveCount(0);
  });

  test('backspace flicked left deletes the reading, then a word', async ({ page }) => {
    await draft(page).fill('設定を変更');
    await kana(page, 'か').click();
    await kana(page, 'な').click();
    const guide = page.getByTestId('flick-pop');
    await flick(page, named(page, '削除'), 'left', () => expect(guide.locator('[data-on]')).toHaveText('全部'));
    await expect(composing(page, 'かな')).toHaveCount(0);
    await expect(draft(page)).toHaveValue('設定を変更');
    await flick(page, named(page, '削除'), 'left', () => expect(guide.locator('[data-on]')).toHaveText('1語'));
    await expect(draft(page)).toHaveValue('設定を');
    await named(page, '削除').click();
    await expect(draft(page)).toHaveValue('設定');
  });

  test('the dakuten key flicked puts the mark on, or does nothing', async ({ page }) => {
    const key = named(page, '濁点と小さい文字');
    await kana(page, 'は').click();
    await flick(page, key, 'right');
    await expect(composing(page, 'ぱ')).toBeVisible();
    await flick(page, key, 'left');
    await expect(composing(page, 'ば')).toBeVisible();
    await flick(page, key, 'up');
    await expect(composing(page, 'ば')).toBeVisible();
    await key.click();
    await expect(composing(page, 'ぱ')).toBeVisible();
    await kana(page, 'た').click();
    await flick(page, kana(page, 'た'), 'up');
    await flick(page, key, 'up');
    await expect(composing(page, 'ぱたっ')).toBeVisible();
  });
});

test('a pane at work offers the send button, not stop, while words are on their way', async ({ page }) => {
  const [first] = PANES;
  const working = { ...first, agentSessionId: 'sess-1', blocks: [{ ...first.blocks[0], agentSessionId: 'sess-1', indicatorState: 'processing' }] };
  await bootApp(page, { sessions: [working] });
  await convertsSlowly(page);
  await openChatView(page);
  await draft(page).click();
  const stop = page.getByRole('button', { name: '止める（Esc）' });
  const send = page.getByRole('button', { name: '送信', exact: true });
  await expect(stop).toBeVisible();
  // Held up until it has been looked at.
  let answer = () => {};
  const looked = new Promise<void>((r) => {
    answer = r;
  });
  await page.route('**/api/keyboard/convert', async (route) => {
    const { reading } = route.request().postDataJSON() as { reading: string };
    if (reading !== SELF_TEST.reading) await looked;
    await route.fulfill({ json: { candidates: WORDS[reading] ? [WORDS[reading]] : [] } });
  });
  await burst(page, [kana(page, 'か'), kana(page, '、')]);
  await expect(send).toBeEnabled();
  await expect(stop).toHaveCount(0);
  await expect(draft(page)).toHaveValue('');
  answer();
  await expect(draft(page)).toHaveValue('か、');
  await expect(send).toBeEnabled();
});

test.describe('in a pane', () => {
  let sent: { session: string; data: string }[] = [];
  let shown = new Set<string>();
  const typed = () => sent.map((s) => s.data).join('');

  test.beforeEach(async ({ page }, info) => {
    sent = [];
    shown = new Set();
    await page.routeWebSocket('**/ws/**', (ws) => {
      ws.send(JSON.stringify({ type: 'sessions-updated', sessions: PANES }));
      ws.send(JSON.stringify({ type: 'ready' }));
      ws.onMessage((data) => {
        const msg = JSON.parse(String(data));
        const at = PANES.findIndex((p) => p.id === msg.sessionId);
        if (msg.type === 'subscribe' && at >= 0) {
          shown.add(msg.sessionId);
          answerSubscribe(ws, msg, [PANES[at].blocks[0].blockId]);
          const layout = { type: 'leaf', x: 0, y: 0, width: 100, height: 30, blockId: at + 1 };
          ws.send(JSON.stringify({ type: 'layout', sessionId: msg.sessionId, layout, zoomedPaneId: null, coverApplied: true }));
        } else if (msg.type === 'input') {
          sent.push({ session: msg.sessionId, data: Buffer.from(msg.data, 'base64').toString() });
        } else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
      });
    });
    await bootApp(page, { sessions: PANES, ownsWebSocket: true });
    await convertsSlowly(page);
    if (info.project.name === 'responsive-mobile') await page.getByRole('button', { name: 'キーボードを表示' }).click();
    await expect(kb(page)).toBeVisible();
    await kana(page, 'か').click();
    await kana(page, 'な').click();
    await expect(kb(page).getByRole('button', { name: '仮名', exact: true })).toBeVisible();
  });

  test('a key of the row waits behind the commit before it', async ({ page }) => {
    await flick(page, named(page, '削除'), 'left');
    expect(sent).toEqual([]);
    await burst(page, [kana(page, 'さ'), kana(page, 'か'), kana(page, '、'), named(page, 'Tab')]);
    await expect.poll(typed).toBe('坂、\t');
  });

  test('a commit is taken back with as many deletes, and only while nothing else was sent', async ({ page }) => {
    await enter(page).click();
    await expect.poll(typed).toBe('仮名');
    await flick(page, enter(page), 'left');
    await expect.poll(typed).toBe('仮名\x7f\x7f');
    // No frame is drawn in this pane, so there is no caret to show it at.
    await expect(composing(page, 'かな')).toHaveCount(1);
    await enter(page).click();
    await named(page, 'Tab').click();
    await expect.poll(typed).toBe('仮名\x7f\x7f仮名\t');
    await flick(page, enter(page), 'left');
    await page.waitForTimeout(200);
    expect(typed()).toBe('仮名\x7f\x7f仮名\t');
  });

  test('a commit whose characters programs delete by different counts is left as it is', async ({ page }) => {
    await flick(page, named(page, '削除'), 'left');
    await kana(page, 'は').click();
    await kana(page, 'な').click();
    await enter(page).click();
    await expect.poll(typed).toBe('❤️');
    await flick(page, enter(page), 'left');
    await page.waitForTimeout(200);
    expect(typed()).toBe('❤️');
    await expect(composing(page, 'はな')).toHaveCount(0);
  });

  test('a word is deleted with ^W', async ({ page }) => {
    await enter(page).click();
    await flick(page, named(page, '削除'), 'left');
    await expect.poll(typed).toBe('仮名\x17');
  });

  test('a tap on the terminal ends the chance to take a commit back', async ({ page }) => {
    await enter(page).click();
    await expect.poll(typed).toBe('仮名');
    await page.mouse.click(60, 120);
    await flick(page, enter(page), 'left');
    await page.waitForTimeout(200);
    expect(typed()).not.toContain('\x7f');
  });

  test('a pane that changes by itself is not typed what waited in the one before', async ({ page }) => {
    await enter(page).click();
    await expect.poll(typed).toBe('仮名');
    await burst(page, [kana(page, 'さ'), kana(page, 'か'), kana(page, '、')]);
    // Not a trusted key, so it changes the session without a press the keyboard hears of.
    await page.evaluate(() =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', ctrlKey: true, bubbles: true, cancelable: true })),
    );
    await expect.poll(() => shown.has('demo1')).toBe(true);
    await page.waitForTimeout(CONVERT_MS * 2);
    expect(sent.filter((s) => s.session !== 'demo0')).toEqual([]);
  });

  test('going to another session leaves what waited in the one it was typed for', async ({ page }) => {
    await burst(page, [kana(page, '、')]);
    await expect.poll(typed).toBe('仮名、');
    await burst(page, [kana(page, 'さ'), kana(page, 'か'), kana(page, '、')]);
    await page.keyboard.press('Control+2');
    await expect.poll(() => shown.has('demo1')).toBe(true);
    await page.waitForTimeout(CONVERT_MS * 2);
    expect(typed()).toBe('仮名、さか、');
    expect(new Set(sent.map((s) => s.session))).toEqual(new Set(['demo0']));
  });
});

/** A pane whose program is a line of its own: what is typed is written at its caret and drawn, as a shell does. */
test.describe('brackets in a pane that draws its line', () => {
  const PROMPT = '> ';
  let line = { text: '', at: 0 };
  let sent: string[] = [];
  let draw = () => {};
  let cells = false;
  /** How late the page is shown each key. */
  let lagMs = 0;
  const COLS = 40;

  const pickBrackets = async (page: Page) => {
    await kana(page, 'か').click();
    await flick(page, kana(page, 'た'), 'up');
    await named(page, '濁点と小さい文字').click();
    await flick(page, kana(page, 'か'), 'down');
    await kb(page).getByRole('button', { name: '「」', exact: true }).click();
    await expect.poll(() => line).toEqual({ text: '「」', at: 1 });
    // Until the page has been given and has drawn the row.
    await page.waitForTimeout(300);
    sent = [];
  };

  const frame = (seq: number) => {
    const w = new Writer();
    w.u16(1);
    w.u8(MSG_FRAME);
    w.u8(FLAG_KEYFRAME | FLAG_CURSOR_VISIBLE);
    w.u32(seq);
    w.u16(COLS);
    w.u16(10);
    w.u16(PROMPT.length + line.at * 2);
    w.u16(0);
    w.u32(0);
    w.u32(0);
    w.varint(0);
    w.varint(0);
    w.varint(1);
    w.varint(0);
    w.varint(0);
    w.varint(line.text ? 2 : 1);
    for (const [kind, text] of [[SEG_NARROW, PROMPT], [SEG_WIDE, line.text]] as const) {
      if (!text) continue;
      w.varint(kind);
      w.varint(Buffer.from(text).length);
      w.append(Buffer.from(text));
    }
    return Buffer.from(w.written());
  };

  const open = async (page: Page, mobile: boolean, renderer: 'cells' | 'xterm') => {
    line = { text: '', at: 0 };
    sent = [];
    lagMs = 0;
    await page.routeWebSocket('**/ws/**', (ws) => {
      let seq = 0;
      ws.send(JSON.stringify({ type: 'sessions-updated', sessions: [PANES[0]] }));
      ws.send(JSON.stringify({ type: 'ready' }));
      draw = () => {
        const show = (data: string | Buffer) => (lagMs ? setTimeout(() => ws.send(data), lagMs) : ws.send(data));
        if (cells) return show(frame(++seq));
        const viewport = {
          blockId: '%1', cols: COLS, rows: 10, lines: [PROMPT + line.text], cursor: { x: PROMPT.length + line.at * 2, y: 0, visible: true },
          modes: { altScreen: false }, historySize: 0, offset: 0, atTail: true,
        };
        show(JSON.stringify({ type: 'viewport', sessionId: PANES[0].id, blockId: '%1', viewport }));
      };
      ws.onMessage((data) => {
        const msg = JSON.parse(String(data));
        if (msg.type === 'subscribe') {
          cells = answerSubscribe(ws, msg, ['%1']);
          const layout = { type: 'leaf', x: 0, y: 0, width: COLS, height: 10, blockId: 1 };
          ws.send(JSON.stringify({ type: 'layout', sessionId: msg.sessionId, layout, zoomedPaneId: null, coverApplied: true }));
          draw();
        } else if (msg.type === 'input') {
          const bytes = Buffer.from(msg.data, 'base64').toString();
          sent.push(bytes);
          for (const [key] of bytes.matchAll(/\x1b\[[CD]|./gsu)) {
            const { text, at } = line;
            if (key === '\x1b[D') line = { text, at: Math.max(0, at - 1) };
            else if (key === '\x1b[C') line = { text, at: Math.min(text.length, at + 1) };
            else if (key === '\x7f') line = { text: text.slice(0, Math.max(0, at - 1)) + text.slice(at), at: Math.max(0, at - 1) };
            else line = { text: text.slice(0, at) + key + text.slice(at), at: at + 1 };
          }
          draw();
        } else if (msg.type === 'request-viewport') draw();
        else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
      });
    });
    await bootApp(page, { sessions: [PANES[0]], ownsWebSocket: true });
    await convertsSlowly(page);
    // Cells are what a page draws unless something is in the way.
    if (renderer === 'xterm') await page.goto(`/?workspace=${PANES[0].id}&renderer=xterm`);
    if (mobile) await page.getByRole('button', { name: 'キーボードを表示' }).click();
    await expect(kb(page)).toBeVisible();
    await expect.poll(() => cells).toBe(renderer === 'cells');
    await pickBrackets(page);
  };

  for (const renderer of ['cells', 'xterm'] as const) {
    test(`${renderer}: both go while the pane shows them around its cursor, and one character where it does not`, async ({ page }, info) => {
      await open(page, info.project.name === 'responsive-mobile', renderer);
      await named(page, '削除').click();
      await expect.poll(() => line).toEqual({ text: '', at: 0 });
      expect(sent.join('')).toBe('\x1b[C\x7f\x7f');

      // Another device wrote the line anew; no key was pressed here.
      await pickBrackets(page);
      line = { text: 'あい', at: 2 };
      draw();
      await page.waitForTimeout(300);
      await named(page, '削除').click();
      await expect.poll(() => line).toEqual({ text: 'あ', at: 1 });
      expect(sent).toEqual(['\x7f']);
    });
  }

  for (const renderer of ['cells', 'xterm'] as const) {
    test(`${renderer}: a held delete takes both halves on its way, with the screen some keys behind`, async ({ page }, info) => {
      await open(page, info.project.name === 'responsive-mobile', renderer);
      lagMs = 200;
      await kana(page, 'さ').click();
      await kana(page, 'は').click();
      await enter(page).click();
      await expect.poll(() => line).toEqual({ text: '「さは」', at: 3 });
      await page.waitForTimeout(500);
      const box = (await named(page, '削除').boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(1500);
      await page.mouse.up();
      expect(line).toEqual({ text: '', at: 0 });
      expect(sent.join('')).toContain('さは\x7f\x7f\x1b[C\x7f\x7f');
    });
  }

  test('a tap on the terminal makes them plain text', async ({ page }, info) => {
    await open(page, info.project.name === 'responsive-mobile', 'cells');
    await page.mouse.click(60, 120);
    sent = [];
    await named(page, '削除').click();
    await expect.poll(() => sent).toEqual(['\x7f']);
  });

  test('so does putting the keyboard away, with no tap to say so', async ({ page }, info) => {
    test.skip(info.project.name !== 'responsive-tablet', 'a phone puts it away by a touch on the terminal');
    await open(page, false, 'cells');
    const toggle = page.getByTestId('action-keyboard');
    // A click without a press: any other press is one outside the keyboard, which is the test above.
    await toggle.evaluate((b: HTMLElement) => b.click());
    await expect(kb(page)).toHaveCount(0);
    await toggle.evaluate((b: HTMLElement) => b.click());
    await expect(kb(page)).toBeVisible();
    await named(page, '削除').click();
    await expect.poll(() => sent).toEqual(['\x7f']);
  });
});
