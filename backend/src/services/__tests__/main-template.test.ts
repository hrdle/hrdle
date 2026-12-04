import { afterEach, describe, expect, test } from 'bun:test';
import { IDENTITY } from '../../../../shared/identity';
import { SPACE_SCREENSHOT } from '../spaces/space-list';
import { SPACE_MENU_FILE } from '../spaces/space-menu';
import {
  BUNDLED,
  compareVersions,
  fetchNewerTemplate,
  parseManifest,
  renderTemplate,
  resetTemplateForTest,
  sourcesOf,
  TEMPLATE_RUNTIME,
  type TemplateManifest,
} from '../main-template/template';

afterEach(() => resetTemplateForTest());

const manifest = (over: Partial<TemplateManifest> = {}): TemplateManifest => ({
  version: '0.2.0',
  runtime: TEMPLATE_RUNTIME,
  managed: [{ from: 'rules/main.md', to: '.claude/rules/{{binary}}-main.md' }],
  initial: [{ from: 'initial/CLAUDE.md', to: 'CLAUDE.md' }],
  samples: [],
  partials: {},
  ...over,
});

describe('the bundled template', () => {
  test('speaks this server runtime and carries every file it names', () => {
    expect(BUNDLED.manifest.runtime).toBe(TEMPLATE_RUNTIME);
    for (const path of sourcesOf(BUNDLED.manifest)) expect(typeof BUNDLED.files[path]).toBe('string');
  });

  test('renders with nothing left unfilled, and agrees with the names this server uses', () => {
    const { managed, initial, samples, greeting } = renderTemplate(BUNDLED, { server: 'https://host.ts.net:5924' });
    const all = [...managed, ...initial, ...samples, { path: 'greeting', content: greeting ?? '' }];
    expect(greeting).toContain('https://host.ts.net:5924/spaces/habits/');
    for (const file of all) expect(file.content).not.toMatch(/\{\{\w+\}\}/);
    expect(managed.map((f) => f.path)).toContain(`.claude/rules/${IDENTITY.binaryName}-main.md`);
    const spaces = managed.find((f) => f.path === '.claude/rules/spaces.md')?.content ?? '';
    expect(spaces).toContain(SPACE_MENU_FILE);
    expect(spaces).toContain(SPACE_SCREENSHOT);
    expect(spaces).toContain('https://host.ts.net:5924/spaces/<name>/');
    const spaceJson = managed.find((f) => f.path.endsWith('template/space.json'))?.content ?? '';
    expect(JSON.parse(spaceJson).template).toEqual({
      version: BUNDLED.manifest.version,
      runtime: String(TEMPLATE_RUNTIME),
    });
  });
});

describe('parseManifest', () => {
  test('holds files to the main folder', () => {
    const bad = (over: Partial<TemplateManifest>) => () => parseManifest(JSON.stringify(manifest(over)));
    expect(bad({ managed: [{ from: 'a.md', to: '../.bashrc' }] })).toThrow();
    expect(bad({ managed: [{ from: 'a.md', to: 'CLAUDE.md' }] })).toThrow();
    expect(bad({ managed: [{ from: 'a.md', to: '.claude/../x' }] })).toThrow();
    expect(bad({ initial: [{ from: 'a.md', to: 'sub/CLAUDE.md' }] })).toThrow();
    expect(bad({ managed: [{ from: '../secret', to: '.claude/x' }] })).toThrow();
    expect(bad({ samples: [{ from: 'a.html', to: 'spaces/demo/sub/index.html' }] })).toThrow();
    expect(bad({ samples: [{ from: 'a.html', to: 'spaces/Demo/index.html' }] })).toThrow();
    expect(bad({ samples: [{ from: 'a.html', to: 'index.html' }] })).toThrow();
    expect(parseManifest(JSON.stringify(manifest({ samples: [{ from: 'a.html', to: 'spaces/demo/index.html' }] }))).samples)
      .toHaveLength(1);
    expect(bad({ version: 'latest' })).toThrow();
    expect(parseManifest(JSON.stringify(manifest())).version).toBe('0.2.0');
  });
});

test('compareVersions orders by number, not by text', () => {
  expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
  expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
});

describe('fetchNewerTemplate', () => {
  function github(tags: Record<string, TemplateManifest>) {
    return async (url: string) => {
      if (url.includes('/tags')) {
        return new Response(JSON.stringify(Object.keys(tags).map((name) => ({ name }))));
      }
      const m = /\/(v[\d.]+)\/(.+)$/.exec(url);
      const m2 = m ? tags[m[1]] : undefined;
      if (!m || !m2) return new Response('', { status: 404 });
      if (m[2] === 'template.json') return new Response(JSON.stringify(m2));
      return new Response(`file ${m[2]} of ${m[1]}`);
    };
  }

  test('takes the newest tag this runtime can use, skipping one written for another', async () => {
    const fetchImpl = github({
      'v0.3.0': manifest({ version: '0.3.0', runtime: TEMPLATE_RUNTIME + 1 }),
      'v0.2.0': manifest({ version: '0.2.0' }),
      'v0.0.1': manifest({ version: '0.0.1' }),
    });
    const bundle = await fetchNewerTemplate('0.1.0', fetchImpl);
    expect(bundle?.manifest.version).toBe('0.2.0');
    expect(bundle?.files['rules/main.md']).toBe('file rules/main.md of v0.2.0');
  });

  test('nothing when no tag is newer, or a tag disagrees with its own name', async () => {
    expect(await fetchNewerTemplate('0.2.0', github({ 'v0.2.0': manifest() }))).toBeNull();
    expect(await fetchNewerTemplate('0.1.0', github({ 'v0.2.0': manifest({ version: '0.9.0' }) }))).toBeNull();
  });
});
