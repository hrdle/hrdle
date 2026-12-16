import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'bun:test';
import { IDENTITY, envVar } from '../../../../shared/identity';

const dataDir = mkdtempSync(join(tmpdir(), 'stt-chat-source-'));
process.env[IDENTITY.dataDirEnv] = dataDir;
process.env.GROQ_API_KEY = 'test-key';
process.env[envVar('GLASSES_RECORD')] = '1';

const { glasses } = await import('../glasses');

const realFetch = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
  delete process.env[envVar('GLASSES_RECORD')];
});

function recorded(): string {
  const dir = join(dataDir, 'glasses-screen-recording');
  if (!existsSync(dir)) return '';
  return readdirSync(dir)
    .map((name) => readFileSync(join(dir, name), 'utf8'))
    .join('');
}

test('speech from the chat stays out of the glasses recording', async () => {
  const answers = ['from the chat', 'from the glasses'];
  globalThis.fetch = (async () => Response.json({ text: answers.shift() })) as unknown as typeof fetch;
  const say = (query: string) =>
    glasses.request(`/stt?format=pcm${query}`, { method: 'POST', body: new Uint8Array(3200) });

  expect(await (await say('&source=chat')).json()).toEqual({ text: 'from the chat' });
  expect(await (await say('')).json()).toEqual({ text: 'from the glasses' });

  for (let i = 0; i < 50 && !recorded().includes('from the glasses'); i++) await Bun.sleep(20);
  expect(recorded()).toContain('from the glasses');
  expect(recorded()).not.toContain('from the chat');
});
