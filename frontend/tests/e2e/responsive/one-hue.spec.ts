import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, type Page, test } from '@playwright/test';
import { SESSION_ACCENTS } from '../../../src/utils/session-colors';
import { bootApp } from './fixtures';

/**
 * Mono is grey and Phosphor is green, whatever color a session, a server or a
 * token of code was given. Night keeps the colors as chosen.
 */

const at = new Date().toISOString();
const session = (id: string, theme?: string) => ({
  id, name: id, theme, createdAt: at, lastAccessedAt: at, state: 'idle', agent: 'claude', currentPath: `/home/dev/${id}`,
});
const SESSIONS = [{ ...session('main', 'purple'), main: true }, ...Object.keys(SESSION_ACCENTS).map((color) => session(color, color))];
const PEER_SESSIONS = [session('on-the-mac')];

/** Every color drawn under `selector` whose hue is not the theme's, as `property color`. */
async function strayHues(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const green = document.documentElement.dataset.palette === 'phosphor';
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    const stray = (color: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      if (a < 8) return false;
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      return green ? spread > 24 && !(g > r && g > b) : spread > 8;
    };
    const found = new Set<string>();
    for (const el of document.querySelectorAll(selector)) {
      if (!el.checkVisibility()) continue;
      const sides = ['top', 'right', 'bottom', 'left'].map((side) => `border-${side}-color`);
      for (const pseudo of [undefined, '::before', '::after']) {
        const style = getComputedStyle(el, pseudo);
        if (pseudo && style.content === 'none') continue;
        for (const property of ['color', 'background-color', 'fill', 'stroke', ...sides]) {
          const color = style.getPropertyValue(property);
          if (color !== 'none' && stray(color)) found.add(`${property} ${color} ${el.getAttribute('class') ?? ''}`);
        }
        for (const property of ['background-image', 'box-shadow']) {
          // An address in the image is not a color.
          const value = style.getPropertyValue(property).replace(/url\([^)]*\)/g, '');
          for (const [color] of value.matchAll(/(?:rgba?|oklab|oklch|color)\([^()]*\)/g)) {
            if (stray(color)) found.add(`${property} ${color} ${el.getAttribute('class') ?? ''}`);
          }
        }
      }
    }
    return [...found];
  }, selector);
}

async function openList(page: Page, look: string): Promise<void> {
  await page.addInitScript((look) => localStorage.setItem('hrdle-theme', look), look);
  await bootApp(page, { sessions: SESSIONS, peerSessions: PEER_SESSIONS });
  await page.locator('[data-onboarding="session-list"]').first().click();
  await expect(page.getByText('on-the-mac').first()).toBeVisible();
  await expect(page.getByText('mac-mini').first()).toBeVisible();
}

/** One element for each token github-dark.css colors, in the chat's code and in the file viewer's. */
async function drawEveryToken(page: Page): Promise<void> {
  const css = readFileSync(createRequire(import.meta.url).resolve('highlight.js/styles/github-dark.css'), 'utf-8');
  const selectors = [...css.matchAll(/^((?:\.hljs[\w.-]*\s*)+)[,{]?\s*$/gm)].map((m) => m[1].trim());
  expect(selectors.length).toBeGreaterThan(30);
  await page.evaluate(
    ({ css, selectors }) => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.prepend(style);
      for (const place of ['', 'cv-code']) {
        for (const selector of selectors) {
          let parent: Element = document.body.appendChild(document.createElement('div'));
          parent.className = `token-probe ${place}`;
          for (const part of selector.split(/\s+/)) {
            parent = parent.appendChild(document.createElement('span'));
            parent.className = `token-probe ${part.split('.').join(' ')}`;
          }
        }
      }
    },
    { css, selectors },
  );
}

for (const look of ['mono', 'phosphor']) {
  test(`${look} draws sessions, servers and code in its own hue`, async ({ page }) => {
    await openList(page, look);
    expect(await strayHues(page, 'body *')).toEqual([]);
    await drawEveryToken(page);
    expect(await strayHues(page, '.token-probe')).toEqual([]);
  });
}

test('night draws a session in the color it was given', async ({ page }) => {
  await openList(page, 'night');
  const found = (await strayHues(page, 'body *')).join('\n');
  for (const color of ['239, 68, 68', '59, 130, 246']) expect(found).toContain(`background-color rgb(${color})`);
});
