import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LocalSttCatalog } from '../catalog';
import { localSttCatalog } from '../catalog';
import { LocalStt } from '../index';
import { LocalSttInstall } from '../install';
import { FAKE_ENGINE, makeWav, makeZip } from './fake-engine';

const base = mkdtempSync(join(tmpdir(), 'stt-install-'));
const model = Buffer.alloc(200_000, 7);
let served: Record<string, Buffer> = {};
let stall = false;
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: (req) => {
    const body = served[new URL(req.url).pathname];
    if (!body) return new Response('no', { status: 404 });
    if (!stall || body !== model) return new Response(new Uint8Array(body));
    return new Response(
      new ReadableStream({
        start: (controller) => controller.enqueue(new Uint8Array(body.subarray(0, 1000))),
      }),
    );
  },
});
afterAll(() => {
  server.stop(true);
  rmSync(base, { recursive: true, force: true });
});

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

function setUp(engine = FAKE_ENGINE, change: (catalog: LocalSttCatalog) => void = () => {}) {
  const zip = makeZip({ 'speech.h': 'header', speech: engine });
  served = { '/engine.zip': zip, '/model.gguf': model };
  const catalog: LocalSttCatalog = {
    engine: {
      version: '1',
      program: 'speech',
      url: `${server.url}engine.zip`,
      bytes: zip.length,
      sha256: sha256(zip),
    },
    model: {
      name: 'fake',
      label: 'Fake',
      languages: ['ja'],
      url: `${server.url}model.gguf`,
      bytes: model.length,
      sha256: sha256(model),
    },
    installedBytes: 300_000,
    memoryBytes: 1,
  };
  change(catalog);
  const root = join(base, crypto.randomUUID());
  return { root, install: new LocalSttInstall(catalog, () => root) };
}

beforeEach(() => {
  stall = false;
});

describe('LocalSttInstall', () => {
  it('installs on request, and a new process finds it', async () => {
    const { install, root } = setUp();
    expect(await install.status()).toMatchObject({ supported: true, installed: false });
    await install.start();
    expect((await install.status()).installing).toBeDefined();
    await install.settled();
    expect(await install.status()).toMatchObject({ installed: true });
    expect((await install.status()).installing).toBeUndefined();
    expect(existsSync(`${root}.partial`)).toBe(false);

    const again = await new LocalSttInstall(null, () => root).installed();
    expect(again).toMatchObject({ name: 'fake', label: 'Fake', languages: ['ja'] });
  });

  it('keeps nothing of a file that is not the one pinned', async () => {
    const { install, root } = setUp(FAKE_ENGINE, (c) => {
      c.model.sha256 = sha256(Buffer.from('another'));
    });
    await install.start();
    await install.settled();
    expect(await install.status()).toMatchObject({ installed: false, error: 'corrupt' });
    expect(existsSync(root)).toBe(false);
    expect(existsSync(`${root}.partial`)).toBe(false);
  });

  it('never runs an engine that is not the one pinned', async () => {
    const ran = join(base, 'ran');
    const { install } = setUp(`#!/bin/sh\ntouch ${ran}\n`, (c) => {
      c.engine.sha256 = '0'.repeat(64);
    });
    await install.start();
    await install.settled();
    expect((await install.status()).error).toBe('corrupt');
    expect(existsSync(ran)).toBe(false);
  });

  it('finds out that the engine does not run before fetching the model', async () => {
    const { install } = setUp('#!/bin/sh\nexit 1\n');
    served = { '/engine.zip': served['/engine.zip'] };
    await install.start();
    await install.settled();
    expect((await install.status()).error).toBe('cannot-run');
  });

  it('refuses when the disk is too small', async () => {
    const { install } = setUp(FAKE_ENGINE, (c) => {
      c.installedBytes = Number.MAX_SAFE_INTEGER;
    });
    await install.start();
    await install.settled();
    expect((await install.status()).error).toBe('no-space');
  });

  it('reports a failed download and can be asked again', async () => {
    const { install } = setUp();
    const files = served;
    served = {};
    await install.start();
    await install.settled();
    expect((await install.status()).error).toBe('download');
    served = files;
    await install.start();
    await install.settled();
    const status = await install.status();
    expect(status.installed).toBe(true);
    expect(status.error).toBeUndefined();
  });

  it('removing stops an install under way and leaves nothing', async () => {
    stall = true;
    const { install, root } = setUp();
    await install.start();
    await Bun.sleep(100);
    await install.remove();
    const status = await install.status();
    expect(status).toMatchObject({ installed: false });
    expect(status.error).toBeUndefined();
    expect(existsSync(`${root}.partial`)).toBe(false);
  });
});

it('transcribes with what was installed, and not after it is removed', async () => {
  const { install, root } = setUp();
  const stt = new LocalStt(install);
  const wav = makeWav(new Int16Array(160));
  await expect(stt.transcribe(wav, [])).rejects.toThrow('not installed');
  await install.start();
  await install.settled();
  expect(await stt.transcribe(wav, ['Hrdle=ハードル'])).toBe('heard 160 Hrdle=ハードル');
  await stt.remove();
  expect(existsSync(root)).toBe(false);
  await expect(stt.transcribe(wav, [])).rejects.toThrow('not installed');
});

describe('localSttCatalog', () => {
  it('offers the engine only where it has been run', () => {
    expect(localSttCatalog('linux-x64')).not.toBeNull();
    expect(localSttCatalog('linux-arm64')).toBeNull();
    expect(localSttCatalog('darwin-arm64')).toBeNull();
  });
});
