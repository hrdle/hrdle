import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { createViewerFrame } from '../../../routes/viewer-frame';
import {
  checkViewerToken,
  issueViewerToken,
  VIEWER_FRAME_PREFIX,
  viewerCsp,
  viewerFramePath,
  wrapperCsp,
} from '../viewer-frame';
import { listViewers, parseViewerManifest } from '../viewer-list';

const SECRET = 'test-secret';
const ORIGIN = 'https://box.example.ts.net:5924';

describe('viewer token', () => {
  test('is good for its own viewer and origin until it expires', () => {
    const now = 1_000_000;
    const token = issueViewerToken('slides', ORIGIN, SECRET, now);
    expect(checkViewerToken(token, 'slides', SECRET, now + 1000)).toBe(ORIGIN);
    expect(checkViewerToken(token, 'other', SECRET, now + 1000)).toBeNull();
    expect(checkViewerToken(token, 'slides', 'another-secret', now + 1000)).toBeNull();
    expect(checkViewerToken(token, 'slides', SECRET, now + 13 * 60 * 60 * 1000)).toBeNull();
  });

  test('a payload changed after signing is refused', () => {
    const token = issueViewerToken('slides', ORIGIN, SECRET);
    const [, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ n: 'slides', o: 'https://evil.example', e: Date.now() + 1e9 })).toString('base64url');
    expect(checkViewerToken(`${forged}.${mac}`, 'slides', SECRET)).toBeNull();
  });
});

describe('CSP', () => {
  test('the viewer can connect nowhere and load only its own folder', () => {
    const csp = viewerCsp(ORIGIN, 'tok', 'slides');
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain(`script-src ${ORIGIN}${VIEWER_FRAME_PREFIX}/tok/slides/v/ `);
    expect(csp).not.toContain("'self'");
    expect(csp).not.toMatch(/allow-same-origin|allow-forms|allow-popups|allow-top-navigation/);
  });

  test("the wrapper's frame holds the viewer's page and nothing else", () => {
    const csp = wrapperCsp(ORIGIN, 'tok', 'slides');
    expect(csp).toContain(`frame-src ${ORIGIN}${VIEWER_FRAME_PREFIX}/tok/slides/v/index.html;`);
    expect(csp).toContain(`frame-ancestors ${ORIGIN}`);
    expect(csp).toContain("default-src 'none'");
  });

});

describe('viewer manifest', () => {
  test('types are normalised; a viewer that opens nothing is not one', () => {
    expect(parseViewerManifest('a', '{"title":"Slides","extensions":[".MD","markdown"],"mimeTypes":["text/markdown","bad"]}')).toEqual({
      name: 'a',
      title: 'Slides',
      description: undefined,
      extensions: ['md', 'markdown'],
      mimeTypes: ['text/markdown'],
    });
    expect(parseViewerManifest('a', '{"title":"Nothing"}')).toBeNull();
    expect(parseViewerManifest('a', 'not json')).toBeNull();
  });
});

describe('viewer frame route', () => {
  let folder: string;
  let outside: string;
  let app: Hono;

  async function viewer(name: string, files: Record<string, string>): Promise<void> {
    const dir = join(folder, 'viewers', name);
    await mkdir(dir, { recursive: true });
    for (const [file, body] of Object.entries(files)) {
      await mkdir(join(dir, file, '..'), { recursive: true });
      await writeFile(join(dir, file), body);
    }
  }

  function url(name: string, rest = '', token = issueViewerToken(name, ORIGIN, SECRET)): string {
    return `${viewerFramePath(token, name)}${rest}`;
  }

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'viewer-frame-'));
    outside = await mkdtemp(join(tmpdir(), 'viewer-outside-'));
    await viewer('slides', {
      'index.html': '<!doctype html><h1>slides</h1>',
      'viewer.json': '{"title":"Slides","extensions":["md"]}',
      'lib/app.js': 'console.log(1)',
      'app.ts': 'export default 1',
      '.env': 'SECRET=1',
    });
    const inner = createViewerFrame(async () => folder, () => SECRET);
    app = new Hono();
    app.route(VIEWER_FRAME_PREFIX, inner);
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  test('the wrapper and the page are served with their CSP', async () => {
    const token = issueViewerToken('slides', ORIGIN, SECRET);
    const wrapper = await app.request(url('slides', '', token));
    expect(wrapper.status).toBe(200);
    expect(wrapper.headers.get('content-security-policy')).toBe(wrapperCsp(ORIGIN, token, 'slides'));
    expect(await wrapper.text()).toContain('<iframe sandbox="allow-scripts" src="v/index.html"');

    const page = await app.request(url('slides', 'v/index.html', token));
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toBe(viewerCsp(ORIGIN, token, 'slides'));
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await page.text()).toBe('<!doctype html><h1>slides</h1>');

    const script = await app.request(url('slides', 'v/lib/app.js', token));
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toContain('text/javascript');
    expect(script.headers.get('content-security-policy')).toBe(viewerCsp(ORIGIN, token, 'slides'));
  });

  test('no token, a forged one, or one for another viewer opens nothing', async () => {
    await viewer('other', { 'index.html': 'x', 'viewer.json': '{"extensions":["txt"]}' });
    expect((await app.request(`${VIEWER_FRAME_PREFIX}/nothing/slides/`)).status).toBe(404);
    expect((await app.request(url('slides', '', issueViewerToken('slides', ORIGIN, 'wrong'))))).toHaveProperty('status', 404);
    expect((await app.request(url('slides', 'v/index.html', issueViewerToken('other', ORIGIN, SECRET)))).status).toBe(404);
  });

  test('the address the new-viewer skill asks answers 308 without a token, main on or off', async () => {
    expect((await app.request(`${VIEWER_FRAME_PREFIX}/x/x`)).status).toBe(308);
    const off = new Hono();
    off.route(VIEWER_FRAME_PREFIX, createViewerFrame(async () => null, () => SECRET));
    expect((await off.request(`${VIEWER_FRAME_PREFIX}/x/x`)).status).toBe(308);
  });

  test('only static files inside the folder are served', async () => {
    await writeFile(join(outside, 'secret.js'), 'leak');
    await symlink(join(outside, 'secret.js'), join(folder, 'viewers', 'slides', 'link.js'));
    for (const rest of ['v/app.ts', 'v/.env', 'v/link.js', 'v/../viewer.json', 'v/%2e%2e/%2e%2e/x.js', 'v/missing.js']) {
      expect((await app.request(url('slides', rest))).status).toBe(404);
    }
  });

  test('nothing is served while the main is off', async () => {
    const off = new Hono();
    off.route(VIEWER_FRAME_PREFIX, createViewerFrame(async () => null, () => SECRET));
    expect((await off.request(url('slides', 'v/index.html'))).status).toBe(404);
  });

  test('listViewers needs both the page and the manifest', async () => {
    await viewer('no-page', { 'viewer.json': '{"extensions":["md"]}' });
    await viewer('no-manifest', { 'index.html': 'x' });
    expect((await listViewers(folder)).map((v) => v.name)).toEqual(['slides']);
  });
});
