import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../../shared/identity';
import type { LocalSttStatus } from '../../../../shared/types';
import { FAKE_ENGINE } from '../../services/local-stt/__tests__/fake-engine';

/** Speech through the engine installed on this machine, which never leaves it. */
const dataDir = mkdtempSync(join(tmpdir(), 'stt-local-'));
const previousDataDir = process.env[IDENTITY.dataDirEnv];
const previousKey = process.env.GROQ_API_KEY;
const realFetch = globalThis.fetch;

const { glasses } = await import('../glasses');
const { localStt } = await import('../../services/local-stt');
const { sttUsageService } = await import('../../services/stt-usage');
const { resetSttHealth } = await import('../../services/stt-provider');
const { setSessionSttPrompt } = await import('../../services/session-metadata');
const { resetGlassesSettingsCache, updateGlassesSettings } = await import(
  '../../services/glasses-settings'
);

async function putEngine(program = FAKE_ENGINE) {
  await localStt.remove();
  const dir = join(dataDir, 'local-stt');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'speech'), program);
  chmodSync(join(dir, 'speech'), 0o755);
  writeFileSync(
    join(dir, 'installed.json'),
    JSON.stringify({ name: 'fake-ja', label: 'Fake', languages: ['ja'] }),
  );
}

let sent: Array<{ url: string; form: FormData }> = [];

// The route answers without waiting for its tally to be written, and a write
// left behind lands in the next test's count.
const record = sttUsageService.record.bind(sttUsageService);
let records: Promise<void>[] = [];
const recordSpy = spyOn(sttUsageService, 'record').mockImplementation((outcome) => {
  const written = record(outcome);
  records.push(written);
  return written;
});
const recordsWritten = async () => {
  await Promise.all(records);
  records = [];
};

beforeEach(async () => {
  process.env[IDENTITY.dataDirEnv] = dataDir;
  process.env.GROQ_API_KEY = 'test-key';
  resetGlassesSettingsCache();
  resetSttHealth();
  sent = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), form: init?.body as FormData });
    return Response.json({ text: 'from groq' });
  }) as typeof fetch;
  await putEngine();
  await updateGlassesSettings({ sttOrder: ['local', 'groq', 'custom'] });
});

afterEach(async () => {
  await recordsWritten();
  globalThis.fetch = realFetch;
  await localStt.remove();
  await updateGlassesSettings({
    sttProvider: null,
    sttFallback: null,
    sttLang: null,
    sttEndpointUrl: null,
    sttEndpointModel: null,
  });
  resetSttHealth();
  resetGlassesSettingsCache();
  if (previousDataDir === undefined) delete process.env[IDENTITY.dataDirEnv];
  else process.env[IDENTITY.dataDirEnv] = previousDataDir;
  if (previousKey === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = previousKey;
});
afterAll(() => {
  recordSpy.mockRestore();
  rmSync(dataDir, { recursive: true, force: true });
});

/** Its files deleted by hand, as a server started after that reads it. */
async function deleteByHand() {
  await localStt.install.installed();
  rmSync(join(dataDir, 'local-stt'), { recursive: true });
  (localStt.install as unknown as { known: undefined }).known = undefined;
}

const speak = (query = '') =>
  glasses.request(`/stt${query}`, { method: 'POST', body: new Uint8Array(3200) });
const textOf = async (res: Response) => ((await res.json()) as { text: string }).text;

describe('POST /stt with the local engine chosen', () => {
  test('stays on this machine, with the words of the workspace spoken to', async () => {
    await setSessionSttPrompt('s1', 'Hrdle=ハードル');
    await setSessionSttPrompt('s2', 'ぬか床=ヌカドコ');

    const first = await textOf(await speak('?session=s1'));
    const second = await textOf(await speak('?session=s2'));

    expect(first).toContain('heard 1600 Hrdle=ハードル');
    expect(second).toContain('ぬか床=ヌカドコ');
    expect(second).not.toContain('Hrdle');
    expect(sent).toEqual([]);
  });

  test('with the fallback off, fails rather than leaves this machine when the engine dies', async () => {
    await updateGlassesSettings({ sttFallback: 'off' });
    await putEngine('#!/bin/sh\nexit 1\n');
    expect((await speak()).status).toBe(500);
    expect((await speak()).status).toBe(500);
    expect(sent).toEqual([]);
  });

  test('with the fallback off, fails rather than leaves this machine when the engine is gone', async () => {
    await updateGlassesSettings({ sttFallback: 'off' });
    await deleteByHand();
    const res = await speak();
    expect(res.status).toBe(500);
    // The lens says why, rather than to say it again.
    expect(((await res.json()) as { screen: string }).screen).toContain('Haas was not found');
    expect(sent).toEqual([]);
  });

  test('the same with an engine not set up ahead of it, since Haas is still the one used', async () => {
    await updateGlassesSettings({ sttFallback: 'off', sttOrder: ['custom', 'local', 'groq'] });
    await deleteByHand();
    expect((await speak()).status).toBe(500);
    expect(sent).toEqual([]);
  });

  test('not when one set up stands ahead of it: that one is used, as Settings numbers it', async () => {
    await updateGlassesSettings({ sttFallback: 'off', sttOrder: ['groq', 'local', 'custom'] });
    await deleteByHand();
    expect(await textOf(await speak())).toBe('from groq');
  });

  test('with the fallback off, removing it from Settings hands speech to the next one', async () => {
    await updateGlassesSettings({ sttFallback: 'off' });
    await localStt.install.installed();
    await glasses.request('/local-stt', { method: 'DELETE' });
    expect(await textOf(await speak())).toBe('from groq');
  });

  test('one never installed and placed first is passed over, even with the fallback off', async () => {
    await localStt.remove();
    await updateGlassesSettings({ sttFallback: 'off' });
    expect(await textOf(await speak())).toBe('from groq');
  });

  test('with the fallback on, an engine that is gone hands speech to the next one', async () => {
    await deleteByHand();
    expect(await textOf(await speak())).toBe('from groq');
  });

  test('with the fallback off, refuses a language it does not know', async () => {
    await updateGlassesSettings({ sttFallback: 'off' });
    const res = await speak('?lang=en');
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toContain('language (en)');
    expect(sent).toEqual([]);
  });

  test('hands the utterance to the next in the order when the engine dies', async () => {
    await putEngine('#!/bin/sh\nexit 1\n');
    const res = await speak();
    expect(res.status).toBe(200);
    expect(await textOf(res)).toBe('from groq');
    expect(sent).toHaveLength(1);
  });

  test('is passed over for a minute after it fails, then tried again', async () => {
    await putEngine('#!/bin/sh\nexit 1\n');
    await speak();
    await putEngine();
    // Still skipped: the engine that came back is not asked until the window closes.
    expect(await textOf(await speak())).toBe('from groq');
    resetSttHealth();
    expect(await textOf(await speak())).toStartWith('heard 1600');
    expect(sent).toHaveLength(2);
  });

  test('is passed over when it is not installed', async () => {
    await localStt.remove();
    expect(await textOf(await speak())).toBe('from groq');
  });

  test('passes a language it does not know to the next in the order', async () => {
    expect(await textOf(await speak('?lang=en'))).toBe('from groq');
  });

  test('passes over for a minute each one that failed, wherever it stands', async () => {
    await updateGlassesSettings({
      sttEndpointUrl: 'http://mybox.example/v1/audio/transcriptions',
      sttOrder: ['groq', 'custom', 'local'],
    });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ url: String(input), form: init?.body as FormData });
      if (String(input).includes('mybox')) throw new TypeError('connection refused');
      return new Response('quota', { status: 429 });
    }) as typeof fetch;

    expect(await textOf(await speak())).toStartWith('heard 1600');
    expect(await textOf(await speak())).toStartWith('heard 1600');
    expect(sent.map((s) => new URL(s.url).hostname)).toEqual(['api.groq.com', 'mybox.example']);
  });

  test('tries every one again when all of them are down', async () => {
    await updateGlassesSettings({ sttOrder: ['groq', 'local', 'custom'] });
    await putEngine('#!/bin/sh\nexit 1\n');
    groqAnswers(429);
    expect((await speak()).status).toBe(500);
    expect((await speak()).status).toBe(500);
    expect(sent).toHaveLength(2);
  });

  test('goes on through the order, past a server that is down', async () => {
    await updateGlassesSettings({
      sttEndpointUrl: 'http://mybox.example/v1/audio/transcriptions',
      sttOrder: ['local', 'custom', 'groq'],
    });
    await putEngine('#!/bin/sh\nexit 1\n');
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ url: String(input), form: init?.body as FormData });
      if (String(input).includes('mybox')) throw new TypeError('connection refused');
      return Response.json({ text: 'from groq' });
    }) as typeof fetch;

    expect(await textOf(await speak())).toBe('from groq');
    expect(sent.map((s) => s.url)).toEqual([
      expect.stringContaining('mybox'),
      expect.stringContaining('api.groq.com'),
    ]);
  });

  test('counts only what reached Groq as billed', async () => {
    const before = (await sttUsageService.getUsageSummary())?.today.requests ?? 0;
    await speak();
    await recordsWritten();
    expect((await sttUsageService.getUsageSummary())?.today.requests ?? 0).toBe(before);
    await putEngine('#!/bin/sh\nexit 1\n');
    await speak();
    await recordsWritten();
    expect((await sttUsageService.getUsageSummary())?.today.requests).toBe(before + 1);
  });
});

/** Groq answering with `status` (or not at all), recording what reached it. */
function groqAnswers(status: number | 'unreachable') {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), form: init?.body as FormData });
    if (status === 'unreachable') throw new DOMException('timed out', 'TimeoutError');
    return new Response('quota', { status });
  }) as typeof fetch;
}

describe('the local engine while an external one is chosen', () => {
  test('is not used while the external one answers', async () => {
    await updateGlassesSettings({ sttProvider: null });
    expect(await textOf(await speak())).toBe('from groq');
    expect(sent).toHaveLength(1);
  });

  test('stands in when Groq is out of quota', async () => {
    await updateGlassesSettings({ sttProvider: 'groq' });
    groqAnswers(429);

    const res = await speak('?lang=ja');

    expect(res.status).toBe(200);
    expect(await textOf(res)).toStartWith('heard 1600');
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain('api.groq.com');
  });

  test('stands in for a Groq that fails (5xx) or never answers', async () => {
    await updateGlassesSettings({ sttProvider: 'groq' });
    groqAnswers(503);
    expect(await textOf(await speak())).toStartWith('heard 1600');
    resetSttHealth();
    groqAnswers('unreachable');
    expect(await textOf(await speak())).toStartWith('heard 1600');
  });

  test('takes the next utterance without asking Groq again for a minute', async () => {
    await updateGlassesSettings({ sttProvider: 'groq' });
    groqAnswers(429);
    await speak();
    await speak();
    expect(sent).toHaveLength(1);
  });

  test('comes before a configured custom server', async () => {
    await updateGlassesSettings({
      sttProvider: 'groq',
      sttEndpointUrl: 'http://127.0.0.1:9/v1/audio/transcriptions',
    });
    groqAnswers(429);
    expect(await textOf(await speak())).toStartWith('heard 1600');
    expect(sent.map((s) => s.url)).toEqual([expect.stringContaining('api.groq.com')]);
    await updateGlassesSettings({ sttEndpointUrl: null });
  });

  test('is not used for a 4xx that would answer the same anywhere', async () => {
    await updateGlassesSettings({ sttProvider: 'groq' });
    groqAnswers(400);
    expect((await speak()).status).toBe(502);
  });

  test('fails as before when it is not installed', async () => {
    await updateGlassesSettings({ sttProvider: 'groq' });
    await localStt.remove();
    groqAnswers(429);
    expect((await speak()).status).toBe(502);
  });

  test('is not used when the fallback is switched off', async () => {
    await updateGlassesSettings({ sttProvider: 'groq', sttFallback: 'off' });
    groqAnswers(429);
    expect((await speak()).status).toBe(502);
  });

  test('is not used for a language it does not know', async () => {
    await updateGlassesSettings({ sttProvider: 'groq' });
    groqAnswers(429);
    expect((await speak('?lang=en')).status).toBe(502);
  });

  test('the dashboard names it, and does not call it billed', async () => {
    await updateGlassesSettings({ sttProvider: 'groq' });
    groqAnswers(429);
    await speak();
    const usage = await sttUsageService.getUsageSummary();
    expect(usage).toMatchObject({ primaryDown: true, provider: 'Fake', providerBilled: false });
    expect(usage?.lastFallbackAt).toBeDefined();
  });

  test('the prompt carries the words without their readings', async () => {
    await updateGlassesSettings({ sttProvider: 'groq' });
    await setSessionSttPrompt('s1', 'Hrdle=ハードル');
    await speak('?session=s1');
    expect(String(sent[0].form.get('prompt'))).toStartWith('Hrdle、');
    expect(String(sent[0].form.get('prompt'))).not.toContain('ハードル');
  });
});

test('the preview shows what the local engine is given', async () => {
  await setSessionSttPrompt('s1', 'Hrdle=ハードル');
  const preview = (await (await glasses.request('/stt-preview?session=s1')).json()) as Record<string, unknown>;
  expect(preview).toMatchObject({
    destination: 'Fake',
    model: 'fake-ja',
    fallback: 'Groq',
    route: ['Fake', 'Groq'],
  });
  expect(preview.prompt).toStartWith('Hrdle=ハードル、');
});

describe('its settings', () => {
  const settings = async () =>
    ((await (await glasses.request('/settings')).json()) as {
      sttEndpoint: {
        provider: string;
        order: string[];
        providers: string[];
        destination: string;
        fallback: boolean;
        route: string[];
        localGone: boolean;
      };
    }).sttEndpoint;

  test('it is offered as a choice only while it is installed', async () => {
    expect(await settings()).toMatchObject({
      provider: 'local',
      order: ['local', 'groq', 'custom'],
      providers: ['groq', 'custom', 'local'],
      destination: 'Fake',
      route: ['Fake', 'Groq'],
    });

    const res = await glasses.request('/local-stt', { method: 'DELETE' });

    expect(((await res.json()) as LocalSttStatus).installed).toBe(false);
    // Its place is kept for when it is installed again.
    expect(await settings()).toMatchObject({
      provider: 'local',
      order: ['local', 'groq', 'custom'],
      providers: ['groq', 'custom'],
      destination: 'Groq',
      localGone: false,
    });
  });

  test('an engine deleted by hand is still where speech goes with the fallback off, and the screen is told', async () => {
    await updateGlassesSettings({ sttFallback: 'off' });
    await deleteByHand();
    expect(await settings()).toMatchObject({
      providers: ['groq', 'custom'],
      destination: 'Fake',
      route: ['Fake'],
      localGone: true,
    });
  });

  test('an older screen choosing Haas keeps speech on this machine', async () => {
    const put = (body: unknown) =>
      glasses.request('/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    await put({ sttProvider: 'groq' });
    expect((await settings()).route).toEqual(['Groq', 'Fake']);
    await put({ sttProvider: 'local' });
    expect(await settings()).toMatchObject({ order: ['local', 'groq', 'custom'], fallback: false, route: ['Fake'] });
    // Choosing another there turns back on the fallback that choosing Haas turned off.
    await put({ sttProvider: 'groq' });
    expect(await settings()).toMatchObject({ fallback: true, route: ['Groq', 'Fake'] });
    // A fallback in the same patch still wins.
    await put({ sttProvider: 'local', sttFallback: 'on' });
    expect((await settings()).route).toEqual(['Fake', 'Groq']);
  });

  test('an older screen leaves alone a fallback the person switched off', async () => {
    const put = (body: unknown) =>
      glasses.request('/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    await put({ sttFallback: 'off' });
    await put({ sttProvider: 'local' });
    await put({ sttProvider: 'groq' });
    expect(await settings()).toMatchObject({ fallback: false, route: ['Groq'] });
  });

  test('the order is stored as arranged, and the glasses screen moves one to the front', async () => {
    const put = (body: unknown) =>
      glasses.request('/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await put({ sttOrder: ['groq', 'local'] })).status).toBe(200);
    expect((await settings()).order).toEqual(['groq', 'local', 'custom']);
    await put({ sttProvider: 'custom' });
    expect((await settings()).order).toEqual(['custom', 'groq', 'local']);
    expect((await put({ sttOrder: ['groq', 'groq'] })).status).toBe(400);
    expect((await put({ sttOrder: ['whisper'] })).status).toBe(400);
  });

  test('the route names who hears an utterance, in order', async () => {
    const custom = { sttEndpointUrl: 'http://mybox.example/v1', sttEndpointModel: 'w' };
    await updateGlassesSettings({ ...custom, sttProvider: null });
    expect((await settings()).route).toEqual(['mybox', 'Fake', 'Groq']);
    await updateGlassesSettings({ sttProvider: 'groq' });
    expect((await settings()).route).toEqual(['Groq', 'Fake', 'mybox']);
    await updateGlassesSettings({ sttOrder: ['local', 'groq', 'custom'] });
    expect((await settings()).route).toEqual(['Fake', 'Groq', 'mybox']);
    await updateGlassesSettings({ sttFallback: 'off' });
    expect((await settings()).route).toEqual(['Fake']);
    await updateGlassesSettings({ sttFallback: null });

    // Groq with no key cannot be tried, so the engine here takes it all.
    delete process.env.GROQ_API_KEY;
    await updateGlassesSettings({ sttEndpointUrl: null, sttEndpointModel: null, sttProvider: null });
    expect((await settings()).route).toEqual(['Fake']);
    await localStt.remove();
    expect((await settings()).route).toEqual([]);
  });
});
