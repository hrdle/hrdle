// Where a transcription goes, resolved from the glasses settings. The two
// halves of a target (URL and model) always come from the same source -
// mixing the store's Groq model names with a custom endpoint's URL 400s on
// every utterance.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../shared/identity';
import {
  loadGlassesSettings,
  resetGlassesSettingsCache,
  updateGlassesSettings,
} from '../../src/services/glasses-settings';
import { resolveSttEndpoint, sttTargets } from '../../src/services/stt-provider';

const DATA_DIR_ENV = IDENTITY.dataDirEnv;
const ENDPOINT = 'https://stt-host.example/v1/audio/transcriptions';

let tempDir: string;
let prevDataDir: string | undefined;
const prevGroqKey = process.env.GROQ_API_KEY;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'stt-targets-'));
  prevDataDir = process.env[DATA_DIR_ENV];
  process.env[DATA_DIR_ENV] = tempDir;
  process.env.GROQ_API_KEY = 'test-key';
  resetGlassesSettingsCache();
});

afterEach(async () => {
  if (prevDataDir === undefined) delete process.env[DATA_DIR_ENV];
  else process.env[DATA_DIR_ENV] = prevDataDir;
  if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = prevGroqKey;
  resetGlassesSettingsCache();
  await rm(tempDir, { recursive: true, force: true });
});

describe('where a transcription goes', () => {
  test('nothing configured means Groq, with no fallback to speak of', async () => {
    const { primary, fallbacks, source, provider } = await sttTargets('whisper-large-v3-turbo');
    expect(primary.label).toBe('Groq');
    expect(primary.billed).toBe(true);
    expect(fallbacks).toEqual([]);
    expect(source).toBe('none');
    expect(provider).toBe('groq');
  });

  test('a configured endpoint becomes the primary, model included, with Groq as the escape', async () => {
    await updateGlassesSettings({
      sttEndpointUrl: 'https://stt-host.example:8447/v1/audio/transcriptions',
      sttEndpointModel: 'whisper-1',
    });

    const { primary, fallbacks, source, provider } = await sttTargets('whisper-large-v3-turbo');
    expect(source).toBe('setting');
    expect(provider).toBe('custom');
    expect(primary.url).toContain('stt-host');
    expect(primary.model).toBe('whisper-1');
    expect(primary.billed).toBe(false);
    // The escape speaks the *chosen* model, not the endpoint's own.
    expect(fallbacks[0]?.label).toBe('Groq');
    expect(fallbacks[0]?.model).toBe('whisper-large-v3-turbo');
  });

  test('an endpoint with no model of its own uses the chosen default', async () => {
    await updateGlassesSettings({
      sttEndpointUrl: 'https://stt-host.example/v1/audio/transcriptions',
    });
    const { primary } = await sttTargets('whisper-large-v3');
    expect(primary.model).toBe('whisper-large-v3');
  });

  test('the fallback switch turns the escape off', async () => {
    await updateGlassesSettings({
      sttEndpointUrl: 'https://stt-host.example/v1/audio/transcriptions',
      sttFallback: 'off',
    });
    const { fallbacks } = await sttTargets('whisper-large-v3-turbo');
    expect(fallbacks).toEqual([]);
  });

  test('choosing Groq first keeps the custom endpoint as the escape', async () => {
    await updateGlassesSettings({
      sttEndpointUrl: 'https://stt-host.example/v1/audio/transcriptions',
      sttEndpointModel: 'whisper-1',
      sttProvider: 'groq',
    });
    const { primary, fallbacks, provider } = await sttTargets('whisper-large-v3-turbo');
    expect(provider).toBe('groq');
    expect(primary.label).toBe('Groq');
    expect(primary.billed).toBe(true);
    // The escape runs the other way - and carries its own model with it.
    expect(fallbacks[0]?.label).toBe('stt-host');
    expect(fallbacks[0]?.model).toBe('whisper-1');
  });

  test('choosing the custom server with no URL set resolves to Groq entire', async () => {
    // A choice pointing at nothing must not take every utterance down with it.
    await updateGlassesSettings({ sttProvider: 'custom' });
    const { primary, provider } = await sttTargets('whisper-large-v3-turbo');
    expect(provider).toBe('groq');
    expect(primary.label).toBe('Groq');
  });

  test('clearing the endpoint returns to Groq', async () => {
    await updateGlassesSettings({ sttEndpointUrl: 'https://stt-host.example/v1' });
    await updateGlassesSettings({ sttEndpointUrl: null, sttEndpointModel: null, sttFallback: null });

    const endpoint = await resolveSttEndpoint();
    expect(endpoint.source).toBe('none');
  });

  test('a URL that is not http(s) never reaches the store', async () => {
    await updateGlassesSettings({ sttEndpointUrl: 'file:///etc/passwd' });
    const endpoint = await resolveSttEndpoint();
    expect(endpoint.source).toBe('none');
  });
});

describe('the order an utterance tries them in', () => {
  const labels = async () => {
    const { primary, fallbacks } = await sttTargets('whisper-large-v3-turbo');
    return [primary, ...fallbacks].map((target) => target.label);
  };

  test('follows the stored order, passing over what is not set up', async () => {
    await updateGlassesSettings({ sttEndpointUrl: ENDPOINT, sttOrder: ['groq', 'custom', 'local'] });
    expect(await labels()).toEqual(['Groq', 'stt-host']);
    await updateGlassesSettings({ sttOrder: ['local', 'custom', 'groq'] });
    expect(await labels()).toEqual(['stt-host', 'Groq']);
  });

  test('Groq with no key is passed over, wherever it stands', async () => {
    delete process.env.GROQ_API_KEY;
    await updateGlassesSettings({ sttEndpointUrl: ENDPOINT, sttOrder: ['groq', 'custom'] });
    const { primary, fallbacks, provider, order } = await sttTargets();
    expect(primary.label).toBe('stt-host');
    expect(provider).toBe('custom');
    expect(fallbacks).toEqual([]);
    // The arrangement itself is kept: a key added later puts Groq back first.
    expect(order).toEqual(['groq', 'custom', 'local']);
  });

  test('with nothing set up, Groq is still the destination, to report the missing key', async () => {
    delete process.env.GROQ_API_KEY;
    const { primary, fallbacks } = await sttTargets();
    expect(primary.label).toBe('Groq');
    expect(fallbacks).toEqual([]);
  });

  test('the fallback switch keeps only the first', async () => {
    await updateGlassesSettings({ sttEndpointUrl: ENDPOINT, sttOrder: ['groq', 'custom'], sttFallback: 'off' });
    expect(await labels()).toEqual(['Groq']);
  });

  test('an order naming each transcriber once is completed, and anything else is unset', async () => {
    await updateGlassesSettings({ sttOrder: ['custom'] });
    expect((await sttTargets()).order).toEqual(['custom', 'local', 'groq']);
    await writeFile(join(tempDir, 'glasses-settings.json'), JSON.stringify({ sttOrder: ['nope'] }));
    resetGlassesSettingsCache();
    expect((await sttTargets()).order).toEqual(['groq', 'local', 'custom']);
  });

  test('choosing the first keeps the rest of an arrangement', async () => {
    await updateGlassesSettings({ sttOrder: ['local', 'custom', 'groq'] });
    await updateGlassesSettings({ sttProvider: 'groq' });
    expect((await sttTargets()).order).toEqual(['groq', 'local', 'custom']);
    await updateGlassesSettings({ sttProvider: null });
    expect((await sttTargets()).order).toEqual(['groq', 'local', 'custom']);
    expect((await loadGlassesSettings()).sttOrder).toBeUndefined();
  });
});

describe('a settings file from before the order', () => {
  const legacy = async (stored: Record<string, unknown>) => {
    await writeFile(join(tempDir, 'glasses-settings.json'), JSON.stringify(stored));
    resetGlassesSettingsCache();
    return loadGlassesSettings();
  };

  test('reads its chosen transcriber as the first, the stand-ins after it as they were tried', async () => {
    expect((await legacy({ sttProvider: 'groq' })).sttOrder).toEqual(['groq', 'local', 'custom']);
    expect((await legacy({ sttProvider: 'custom' })).sttOrder).toEqual(['custom', 'local', 'groq']);
  });

  test('keeps speech on this machine where the local engine was chosen', async () => {
    expect(await legacy({ sttProvider: 'local', sttFallback: 'on' })).toMatchObject({
      sttOrder: ['local', 'groq', 'custom'],
      sttFallback: 'off',
    });
  });

  test('is written back in the new shape on the first read', async () => {
    await legacy({ sttProvider: 'local', sttEndpointUrl: ENDPOINT });
    const saved = JSON.parse(await Bun.file(join(tempDir, 'glasses-settings.json')).text());
    expect(saved).toEqual({
      sttEndpointUrl: ENDPOINT,
      sttOrder: ['local', 'groq', 'custom'],
      sttFallback: 'off',
      sttFallbackOffForLocal: true,
    });
  });
});
