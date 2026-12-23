import { type Page, expect, test } from '@playwright/test';
import { actionTestId } from '../../../src/actions/sessionActions';
import { bootApp, openChatView } from './fixtures';

/**
 * Every text field on a touch screen gets Hrdle's flick keyboard, not the
 * system's: one keyboard that follows the focus, at the pane keyboard's spot
 * on a tablet and under everything on a phone held upright. Passwords keep the
 * system's, for its password manager.
 */

const kb = (page: Page) => page.locator('[data-field-keyboard] [data-soft-keyboard]');
const key = (page: Page, label: RegExp) => kb(page).locator('button').filter({ hasText: label }).first();
const enter = (page: Page) => kb(page).getByRole('button', { name: /確定/ }).first();

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x + a.width > b.x + 1 && a.x < b.x + b.width - 1 && a.y + a.height > b.y + 1 && a.y < b.y + b.height - 1;

/** Fields put on the page by the test, so each case is one element and nothing else. */
const box = async (l: import('@playwright/test').Locator) => (await l.boundingBox()) as Box;

async function addFields(page: Page) {
  await page.evaluate(() => {
    const layer = document.createElement('div');
    layer.id = 'probe';
    layer.style.cssText = 'position:fixed;inset:0;z-index:70;display:flex;flex-direction:column;justify-content:flex-end;gap:4px;padding:8px;background:rgba(0,0,0,.4)';
    layer.innerHTML = `
      <input id="plain" type="text">
      <input id="secret" type="password">
      <div data-system-keyboard><input id="opted-out" type="text"></div>
      <form id="form"><input id="in-form" type="text"></form>
      <textarea id="area"></textarea>
      <input id="last" type="text" style="margin-bottom:4px">`;
    document.body.append(layer);
    (window as unknown as { submitted: number }).submitted = 0;
    document.getElementById('form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      (window as unknown as { submitted: number }).submitted++;
    });
  });
}

test.describe('the keyboard for every other field', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page);
    await addFields(page);
  });

  test('a text field takes it and the system keyboard stays down', async ({ page }) => {
    const field = page.locator('#plain');
    await field.tap();
    await expect(kb(page)).toHaveCount(1);
    await expect(field).toHaveAttribute('inputmode', 'none');
    await key(page, /^か/).tap();
    await enter(page).tap();
    await expect(field).toHaveValue('か');
    await expect(field).toBeFocused();
  });

  test('a password, and a field marked for the system, keep the system keyboard', async ({ page }) => {
    for (const id of ['#secret', '#opted-out']) {
      await page.locator(id).tap();
      await page.waitForTimeout(300);
      await expect(kb(page)).toHaveCount(0);
      expect(await page.locator(id).getAttribute('inputmode')).toBeNull();
    }
  });

  test('Enter with nothing composed submits the form, and a text area takes a new line', async ({ page }) => {
    await page.locator('#in-form').tap();
    await enter(page).tap();
    await expect.poll(() => page.evaluate(() => (window as unknown as { submitted: number }).submitted)).toBe(1);
    await page.locator('#area').tap();
    await key(page, /^か/).tap();
    await enter(page).tap();
    await enter(page).tap();
    await expect(page.locator('#area')).toHaveValue('か\n');
  });

  test('a field the keyboard would cover is lifted above it', async ({ page }) => {
    const field = page.locator('#last');
    await field.tap();
    await expect(kb(page)).toHaveCount(1);
    await page.waitForTimeout(200);
    expect(overlaps((await field.boundingBox()) as Box, (await kb(page).boundingBox()) as Box)).toBe(false);
  });

  test('the OS key hands a field to the system keyboard, and back', async ({ page }) => {
    const field = page.locator('#plain');
    await field.tap();
    await kb(page).getByRole('button', { name: 'OS のキーボード' }).tap();
    await expect(kb(page)).toHaveCount(0);
    await expect(field).toBeFocused();
    expect(await field.getAttribute('inputmode')).toBeNull();
    await page.getByRole('button', { name: 'Hrdle のキーボードに戻す' }).tap();
    await expect(kb(page)).toHaveCount(1);
    await expect(field).toHaveAttribute('inputmode', 'none');
  });

  test("a flick's guide is drawn over the keyboard", async ({ page }) => {
    await page.locator('#plain').tap();
    const na = (await key(page, /^な/).boundingBox()) as Box;
    await page.mouse.move(na.x + na.width / 2, na.y + na.height / 2);
    await page.mouse.down();
    await page.mouse.move(na.x + na.width / 2 - 40, na.y + na.height / 2, { steps: 3 });
    const z = await page.evaluate(() => {
      const of = (el: Element | null) => Number(el ? getComputedStyle(el).zIndex : Number.NaN);
      const guide = [...document.body.children].find((el) => el.textContent?.includes('に') && !el.querySelector('[data-soft-keyboard]') && el.id !== 'root' && el.id !== 'probe');
      return { guide: of(guide ?? null), keyboard: of(document.querySelector('[data-field-keyboard]')) };
    });
    await page.mouse.up();
    expect(z.guide).toBeGreaterThan(z.keyboard);
  });

  test('it goes when the field loses the focus', async ({ page }) => {
    await page.locator('#plain').tap();
    await expect(kb(page)).toHaveCount(1);
    await page.evaluate(() => document.getElementById('probe')?.remove());
    await expect(kb(page)).toHaveCount(0, { timeout: 2000 });
  });
});

test.describe('the app\'s own fields', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page);
    await page.locator('[data-onboarding="session-list"]').first().click();
    await expect(page.getByRole('button', { name: 'セッション', exact: true })).toBeVisible();
  });

  test('the session search types with it', async ({ page }) => {
    if (test.info().project.name === 'responsive-mobile') await page.getByRole('button', { name: '検索' }).click();
    const search = page.getByPlaceholder('セッション…').filter({ visible: true });
    await search.tap();
    await expect(kb(page)).toHaveCount(1);
    await kb(page).getByRole('button', { name: 'かなと英字の切り替え' }).tap();
    await key(page, /^mno/).tap();
    await expect(search).toHaveValue('m');
  });

  test("Enter in the new session's name runs what Enter does there", async ({ page }) => {
    const created = page.waitForRequest((r) => r.method() === 'POST' && /\/api\/sessions$/.test(r.url()));
    await page.route('**/api/files/browse**', (route) => route.fulfill({ json: { path: '/home/dev', files: [], parentPath: '/home' } }));
    await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
    await page.getByTestId('browse-chip').first().tap();
    await page.getByTestId('session-name-field').tap();
    const name = page.getByTestId('session-name');
    await expect(kb(page)).toHaveCount(1);
    expect(overlaps((await name.boundingBox()) as Box, (await kb(page).boundingBox()) as Box)).toBe(false);
    await enter(page).tap();
    await created;
  });

  test('a dialog moves only when the keyboard would cover it, and its buttons stay in sight', async ({ page }) => {
    await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    const before = await box(dialog);
    await page.getByTestId('place-field').filter({ visible: true }).tap();
    await expect(kb(page)).toHaveCount(1);
    const keyboard = await box(kb(page));
    const create = page.getByTestId('start-session');
    await expect.poll(async () => overlaps(await box(create), keyboard)).toBe(false);
    await expect(create).toBeInViewport();
    // On a tablet the keyboard sits beside it: the dialog stays, and the app
    // behind it (the panes) keeps its size.
    if (test.info().project.name === 'responsive-tablet' && !overlaps(before, keyboard)) {
      expect(await box(dialog)).toEqual(before);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--kb-room-bottom'))).toBe('');
    }
  });
});

const anyKb = (page: Page) => page.locator('[data-soft-keyboard]');

const LONG_FILE = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');

/** The files beside the panes (a phone's take the screen), listing a 200-line file, opened. */
async function openLongFile(page: Page, open = true) {
  const path = '/home/dev/project/long.txt';
  const content = LONG_FILE;
  await page.addInitScript(() => localStorage.setItem('hrdle-language', 'en'));
  await bootApp(page);
  await page.route('**/api/files/**', async (route) => {
    const endpoint = new URL(route.request().url()).pathname.split('/').pop();
    const file = { name: 'long.txt', path, type: 'file', size: content.length, modifiedAt: '2026-01-01T00:00:00.000Z', isHidden: false, extension: 'txt' };
    const body =
      endpoint === 'list'
        ? { path: '/home/dev/project', parentPath: '/home/dev', files: [file] }
        : endpoint === 'read'
          ? { file: { path, content, encoding: 'utf-8', mimeType: 'text/plain', size: content.length, truncated: false, hash: 'h0' } }
          : endpoint === 'changes'
            ? { changes: [] }
            : {};
    await route.fulfill({ json: body }).catch(() => {});
  });
  const files = page.getByTestId(actionTestId('files')).first();
  await files.or(page.getByTestId(actionTestId('block-menu')).first()).first().waitFor();
  if (!(await files.isVisible())) await page.getByTestId(actionTestId('block-menu')).first().tap();
  await files.tap();
  if (open) await page.getByText('long.txt', { exact: true }).first().tap();
}

test.describe('a field in the chat, and the file editor', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  test('the answer field of a question card stays clear of it, and Enter sends', async ({ page }) => {
    const at = '2026-01-01T00:00:00.000Z';
    const pane = { blockId: '%1', isActive: true, agent: 'claude', agentSessionId: 'sess-1', currentCommand: 'claude', indicatorState: 'waiting_input', statusSince: at };
    const session = { createdAt: at, lastAccessedAt: at, state: 'idle', id: 'demo', name: 'demo', currentPath: '/home/dev/project', agent: 'claude', agentSessionId: 'sess-1', blocks: [pane] };
    const answers: unknown[] = [];
    await page.addInitScript(() => localStorage.setItem('hrdle-language', 'ja'));
    await bootApp(page, { sessions: [session] });
    await page.route(/\/question$/, (r) =>
      r.fulfill({
        json: {
          status: 'question',
          question: {
            questionId: 'q1',
            agent: 'claude',
            question: 'Which ones?',
            multiSelect: true,
            options: [
              { index: 0, label: 'users' },
              { index: 1, label: 'accounts' },
              { index: 2, label: 'Type something', freeText: true },
            ],
          },
        },
      }),
    );
    await page.route(/\/answer$/, async (r) => {
      answers.push(r.request().postDataJSON());
      await r.fulfill({ json: { ok: true } });
    });
    await openChatView(page, { timeout: 3000 }).catch(() => {});
    const card = page.getByTestId('chat-question');
    await expect(card).toBeVisible({ timeout: 10_000 });
    await card.getByRole('button', { name: /Type something/ }).tap();
    const answer = card.getByRole('textbox');
    await answer.tap();
    // In a pane on a tablet, so in the panes' slot rather than a layer of its own.
    await expect(anyKb(page)).toHaveCount(1);
    const keyboard = await box(anyKb(page));
    await expect.poll(async () => overlaps(await box(answer), keyboard)).toBe(false);
    expect(overlaps(await box(card.getByRole('button', { name: '回答を送る' })), keyboard)).toBe(false);
    await anyKb(page).locator('button').filter({ hasText: /^か/ }).first().tap();
    await anyKb(page).getByRole('button', { name: /確定/ }).first().tap();
    await expect(answer).toHaveValue('か');
    await anyKb(page).getByRole('button', { name: /確定/ }).first().tap();
    await expect.poll(() => answers).toEqual([expect.objectContaining({ choices: [2], text: 'か' })]);
  });

  test('the file editor keeps its keys, Save and the line being typed on clear of it', async ({ page }) => {
    await openLongFile(page);
    await page.getByRole('button', { name: 'Edit', exact: true }).tap();
    const editor = page.getByTestId('file-editor');
    const text = editor.locator('textarea');
    await expect(text).toHaveValue(LONG_FILE);
    const tablet = test.info().project.name === 'responsive-tablet';
    const pane = page.locator('[data-block-id]').first();
    const paneBefore = tablet ? await box(pane) : null;
    // A line low on the screen, where the keyboard comes up.
    const scroller = await box(editor.locator('.overflow-auto').first());
    const viewport = page.viewportSize() as { width: number; height: number };
    await page.touchscreen.tap(scroller.x + 60, Math.min(scroller.y + scroller.height, viewport.height) - 30);
    await expect(kb(page)).toHaveCount(1);
    const keyboard = await box(kb(page));
    if (paneBefore) {
      // Beside the panes the files make the room themselves and hold the
      // keyboard: the panes are not under it, and keep their size.
      const viewer = await box(page.locator('[data-file-viewer="docked"]'));
      expect(keyboard.x).toBeGreaterThanOrEqual(viewer.x - 1);
      expect(await box(pane)).toEqual(paneBefore);
    }
    expect(overlaps(await box(editor.getByRole('button', { name: 'Save', exact: true })), keyboard)).toBe(false);
    const caretRow = editor.locator('div[style*="surface-hover"]').first();
    await expect.poll(async () => overlaps(await box(caretRow), keyboard)).toBe(false);
    const row = await box(caretRow);
    expect(row.y + row.height).toBeLessThanOrEqual(viewport.height);
    await key(page, /^か/).tap();
    await kb(page).getByRole('button', { name: 'Enter', exact: true }).tap();
    await expect.poll(async () => (await text.inputValue()).includes('か')).toBe(true);
    await expect.poll(async () => overlaps(await box(caretRow), keyboard)).toBe(false);
  });

  test('the comment on a line of code is lifted clear of it', async ({ page }) => {
    await openLongFile(page);
    await page.getByText('line 3', { exact: true }).first().tap();
    const comment = page.getByPlaceholder('Add a comment…');
    await comment.tap();
    await expect(kb(page)).toHaveCount(1);
    const copy = page.getByRole('button', { name: 'Copy Prompt', exact: true });
    await expect.poll(async () => overlaps(await box(comment), await box(kb(page)))).toBe(false);
    expect(overlaps(await box(copy), await box(kb(page)))).toBe(false);
    await expect(copy).toBeInViewport();
  });

  test('moved within the files, it keeps the side the panes keyboard was given', async ({ page }) => {
    test.skip(test.info().project.name !== 'responsive-tablet', 'the files sit beside the panes on a tablet');
    await page.addInitScript(() => localStorage.setItem('hrdle-tablet-keyboard-spot', 'bottom-right'));
    await openLongFile(page, false);
    await page.getByPlaceholder('Filter').tap();
    await expect(kb(page)).toHaveCount(1);
    const handle = await box(page.locator('[data-field-keyboard] [data-keyboard-handle]'));
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, 150, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('hrdle-tablet-keyboard-spot'))).toBe('top-right');
    // By the handle's keys as well, which have only the two edges to go to here.
    const move = page.locator('[data-field-keyboard] [data-keyboard-move]');
    await move.focus();
    for (const [key, spot] of [['ArrowLeft', 'top-right'], ['Enter', 'bottom-right'], ['ArrowUp', 'top-right']]) {
      await page.keyboard.press(key);
      await expect.poll(() => page.evaluate(() => localStorage.getItem('hrdle-tablet-keyboard-spot'))).toBe(spot);
    }
    await expect(move).toBeFocused();
  });
});

test.describe('a phone held sideways', () => {
  test.skip(() => test.info().project.name !== 'responsive-mobile', 'phones only');

  test('a dialog on a screen too short for its footer keeps the field and the rows clear of the keyboard', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('hrdle-language', 'ja');
      localStorage.setItem('hrdle-tablet-keyboard-spot', 'bottom-right');
    });
    await page.setViewportSize({ width: 863, height: 360 });
    await bootApp(page);
    await page.locator('[data-onboarding="session-list"]').first().click();
    await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().click();
    await page.getByTestId('place-field').filter({ visible: true }).tap();
    await expect(kb(page)).toHaveCount(1);
    const keyboard = await box(kb(page));
    // While the field is typed into, the rows have the sheet; its action is
    // back, beside the keyboard's place, once the field is left.
    const field = page.getByTestId('place-field').locator('..');
    await expect.poll(async () => overlaps(await box(field), await box(kb(page)))).toBe(false);
    await expect(field).toBeInViewport();
    // Beside the sheet it has the screen's height, and keys of the size chosen.
    await expect(page.locator('[data-tiny-keyboard]')).toHaveCount(0);
    await expect(page.getByTestId('start-session')).toHaveCount(0);
    await page.getByRole('heading', { name: '新規セッション' }).tap();
    await expect(page.getByTestId('start-session')).toBeInViewport();
  });

  test('a page that would drop the field when narrowed keeps it, above the keyboard', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('hrdle-language', 'ja');
      localStorage.setItem('hrdle-tablet-keyboard-spot', 'bottom-right');
    });
    await page.setViewportSize({ width: 863, height: 360 });
    await bootApp(page);
    await page.locator('[data-onboarding="session-list"]').first().click();
    // A phone's list opens its search from a button, at any width.
    await page.getByRole('button', { name: '検索' }).click();
    const search = page.getByPlaceholder('セッション…').filter({ visible: true });
    await search.tap();
    await expect(kb(page)).toHaveCount(1);
    await page.waitForTimeout(500);
    await expect(search).toBeFocused();
    await expect(kb(page)).toHaveCount(1);
    await page.keyboard.type('t');
    await expect(search).toHaveValue('t');
  });

  test('the file editor keeps lines of text beside it', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hrdle-tablet-keyboard-spot', 'bottom-right'));
    await page.setViewportSize({ width: 863, height: 360 });
    await openLongFile(page);
    await page.getByRole('button', { name: 'Edit', exact: true }).tap();
    const text = page.getByTestId('file-editor').locator('textarea');
    await expect(text).toHaveValue(LONG_FILE);
    await text.tap();
    await expect(kb(page)).toHaveCount(1);
    const keyboard = await box(kb(page));
    await expect.poll(async () => (await box(text)).x + (await box(text)).width).toBeLessThanOrEqual(keyboard.x + 1);
    expect((await box(text)).height).toBeGreaterThan(100);
  });
});
