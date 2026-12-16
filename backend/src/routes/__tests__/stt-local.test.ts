import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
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
  await updateGlassesSettings({ sttProvider: 'local' });
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  await localStt.remove();
  await updateGlassesSettings({ sttProvider: null, sttFallback: null, sttLang: null });
  resetSttHealth();
  resetGlassesSettingsCache();
  if (previousDataDir === undefined) delete process.env[IDENTITY.dataDirEnv];
  else process.env[IDENTITY.dataDirEnv] = previousDataDir;
  if (previousKey === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = previousKey;
});
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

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

  test('fails rather than leaves this machine when the engine dies', async () => {
    await putEngine('#!/bin/sh\nexit 1\n');
    expect((await speak()).status).toBe(500);
    expect((await speak()).status).toBe(500);
    expect(sent).toEqual([]);
  });

  test('fails rather than leaves this machine when the engine is gone', async () => {
    rmSync(join(dataDir, 'local-stt'), { recursive: true });
    expect((await speak()).status).toBe(500);
    expect(sent).toEqual([]);
  });

  test('refuses a language it does not know', async () => {
    const res = await speak('?lang=en');
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toContain('language (en)');
    expect(sent).toEqual([]);
  });
});

describe('the local engine while an external one is chosen', () => {
  test('is not used, whether or not the external one answers', async () => {
    await updateGlassesSettings({ sttProvider: null });
    expect(await textOf(await speak())).toBe('from groq');

    globalThis.fetch = (async () => new Response('quota', { status: 429 })) as unknown as typeof fetch;
    expect((await speak()).status).toBe(502);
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
  expect(preview).toMatchObject({ destination: 'Fake', model: 'fake-ja', fallback: null });
  expect(preview.prompt).toStartWith('Hrdle=ハードル、');
});

describe('its settings', () => {
  const settings = async () =>
    ((await (await glasses.request('/settings')).json()) as {
      sttEndpoint: { provider: string; providers: string[]; destination: string; route: string[] };
    }).sttEndpoint;

  test('it is offered as a choice only while it is installed', async () => {
    expect(await settings()).toMatchObject({
      provider: 'local',
      providers: ['groq', 'custom', 'local'],
      destination: 'Fake',
      route: ['Fake'],
    });

    const res = await glasses.request('/local-stt', { method: 'DELETE' });

    expect(((await res.json()) as LocalSttStatus).installed).toBe(false);
    expect(await settings()).toMatchObject({
      provider: 'groq',
      providers: ['groq', 'custom'],
      destination: 'Groq',
    });
  });

  test('the route names who hears an utterance, in order', async () => {
    const custom = { sttEndpointUrl: 'http://mybox.example/v1', sttEndpointModel: 'w' };
    await updateGlassesSettings({ ...custom, sttProvider: null });
    expect((await settings()).route).toEqual(['mybox', 'Groq']);
    await updateGlassesSettings({ sttProvider: 'groq' });
    expect((await settings()).route).toEqual(['Groq', 'mybox']);
    await updateGlassesSettings({ sttProvider: 'local' });
    expect((await settings()).route).toEqual(['Fake']);

    delete process.env.GROQ_API_KEY;
    await updateGlassesSettings({ sttEndpointUrl: null, sttEndpointModel: null, sttProvider: null });
    expect((await settings()).route).toEqual([]);
  });
});
