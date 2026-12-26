import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { bootApp, openChatView } from './fixtures';

const FILES = join(import.meta.dirname, '../../../../backend/src/services/keyboard/mozc');
/** Sentences to convert, one `before|reading|accepted/accepted` a line. */
const CASES = process.env.MOZC_CASES ?? '';

const kb = (page: Page) => page.locator('[data-soft-keyboard]');
const draft = (page: Page) => page.getByTestId('chat-composer').locator('textarea');

test.describe('Mozc in the page', () => {
  test.skip(() => test.info().project.name === 'responsive-pc', 'touch screens only');

  async function open(page: Page) {
    await page.addInitScript(() => {
      localStorage.setItem('hrdle-language', 'ja');
      localStorage.setItem('hrdle-keyboard-mozc-on', 'true');
    });
    await bootApp(page, { withAgentPane: true });
    await page.route('**/api/keyboard/mozc', (route) => route.fulfill({ json: { rev: 'abcdef0123456789' } }));
    await page.route('**/api/keyboard/mozc/**', (route) => {
      const name = new URL(route.request().url()).pathname.split('/').at(-1) ?? '';
      return route.fulfill({ body: readFileSync(join(FILES, `${name}.gz`)), contentType: 'application/octet-stream' });
    });
    await page.route('**/api/keyboard/learned', (route) => route.fulfill({ json: { words: [] } }));
    await page.route('**/api/keyboard/learned/changes**', (route) => route.fulfill({ json: { success: true } }));
    const ready = page.waitForEvent('console', { predicate: (m) => /Mozc (in the browser|did not open)/.test(m.text()), timeout: 40_000 });
    await page.reload();
    await openChatView(page);
    await draft(page).click();
    const said = (await ready).text();
    console.log(said);
    expect(said).toContain('Mozc in the browser');
  }

  async function type(page: Page, name: string, dir: 0 | 1 | 2 | 3 | 4) {
    const box = await kb(page).getByRole('button', { name, exact: true }).first().boundingBox();
    if (!box) throw new Error(`no key ${name}`);
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    const [dx, dy] = [[0, 0], [-40, 0], [0, -40], [40, 0], [0, 40]][dir];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy);
    await page.mouse.up();
  }

  test('a word put right in one sentence is used in the next', async ({ page }, info) => {
    await open(page);
    const shiyouwo = async () => {
      await type(page, 'さ', 1);
      await type(page, 'や', 4);
      await type(page, 'あ', 2);
      await type(page, 'わ', 1);
    };
    await shiyouwo();
    // きめる
    await type(page, 'か', 1);
    await type(page, 'ま', 3);
    await type(page, 'ら', 2);
    const first = kb(page).locator('[data-candidate]').first();
    await expect(first).toHaveText('使用を決める');
    await kb(page).getByRole('button', { name: '空白', exact: true }).click();
    const panel = page.locator('[data-candidate-panel]');
    const clauses = panel.locator('[data-clauses] button');
    await expect(clauses).toHaveText(['使用を', '決める']);
    await clauses.first().click();
    await page.screenshot({ path: info.outputPath('mozc.png') });
    await panel.locator('[data-writing]').filter({ hasText: /^仕様を$/ }).click();
    await page.waitForTimeout(450);
    await kb(page).getByRole('button', { name: /確定/ }).first().click();
    await expect(draft(page)).toHaveValue('仕様を決める');
    await shiyouwo();
    // かえる
    await type(page, 'か', 0);
    await type(page, 'あ', 3);
    await type(page, 'ら', 2);
    await expect(first).toHaveText(/^仕様を/);
  });

  test('the sentences', async ({ page }, info) => {
    test.skip(!CASES || info.project.name !== 'responsive-mobile', 'needs sentences');
    await open(page);
    const cases = readFileSync(CASES, 'utf8').trim().split('\n').map((l) => l.split('|'));
    const got = await page.evaluate(async (list) => {
      const { mozc } = (await import(/* @vite-ignore */ `${location.origin}/src/keyboard/mozc.ts`)) as { mozc: { open(): Promise<void>; convert(r: string, b: string): Promise<string[]> } };
      await mozc.open();
      const out: { text: string; ms: number }[] = [];
      for (const [before, reading] of list) {
        const t = performance.now();
        const [text] = await mozc.convert(reading, before);
        out.push({ text, ms: performance.now() - t });
      }
      return out;
    }, cases);
    const right = got.filter(({ text }, i) => cases[i][2].split('/').includes(text)).length;
    const ms = got.map((g) => g.ms).sort((a, b) => a - b);
    console.log(`first ${right} of ${cases.length}, median ${ms[ms.length >> 1].toFixed(1)}ms, longest ${ms.at(-1)?.toFixed(1)}ms`);
    for (const [i, { text }] of got.entries()) if (!cases[i][2].split('/').includes(text)) console.log(`  ${cases[i][0]}[${cases[i][1]}] -> ${text}`);
  });
});
