import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../../../shared/identity';
import type { LocalSttCatalog } from '../catalog';
import { localSttCatalog } from '../catalog';
import { LocalStt, upgradeLocalSttAtStart } from '../index';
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

function setUp(
  engine = FAKE_ENGINE,
  change: (catalog: LocalSttCatalog) => void = () => {},
  root = join(base, crypto.randomUUID()),
) {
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
  return { root, install: new LocalSttInstall(catalog, () => root) };
}

beforeEach(() => {
  stall = false;
});

describe('LocalSttInstall', () => {
  it('installs on request, and a new process finds it', async () => {
    const { install, root } = setUp();
    expect(await install.status()).toMatchObject({
      supported: true,
      installed: false,
      version: { model: 'fake', engine: '1' },
    });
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

/** A release that pins another engine and model than the one `setUp` installed in `root`. */
function nextRelease(root: string, engine = FAKE_ENGINE) {
  return setUp(
    engine,
    (c) => {
      c.engine.version = '2';
      c.model.name = 'fake-2';
    },
    root,
  ).install;
}

describe('LocalSttInstall.upgrade', () => {
  it('replaces an install the catalog no longer pins, without showing it as an install', async () => {
    const { install, root } = setUp();
    await install.start();
    await install.settled();

    stall = true;
    const next = nextRelease(root);
    await next.upgrade();
    await Bun.sleep(100);
    const during = await next.status();
    expect(during.installed).toBe(true);
    expect(during.installing).toBeUndefined();
    expect(during.version).toEqual({ model: 'fake', engine: '1' });
    expect(await new LocalSttInstall(null, () => root).installed()).toMatchObject({ name: 'fake' });

    stall = false;
    await next.remove();
    expect(existsSync(root)).toBe(false);
  });

  it('ends with the pinned version in place', async () => {
    const { install, root } = setUp();
    await install.start();
    await install.settled();
    const next = nextRelease(root);
    await next.upgrade();
    await next.settled();
    expect(await next.installed()).toMatchObject({ name: 'fake-2', engineVersion: '2' });
    expect((await next.status()).version).toEqual({ model: 'fake-2', engine: '2' });
    expect(existsSync(`${root}.partial`)).toBe(false);
  });

  it('leaves a current install, and nothing installed, alone', async () => {
    const { install, root } = setUp();
    await install.upgrade();
    await install.settled();
    expect(existsSync(root)).toBe(false);
    await install.start();
    await install.settled();
    served = {};
    await install.upgrade();
    await install.settled();
    expect(await install.status()).toMatchObject({ installed: true });
    expect((await install.status()).error).toBeUndefined();
  });

  it('keeps the old install when the new one fails, and does not report it', async () => {
    const { install, root } = setUp();
    await install.start();
    await install.settled();
    const next = nextRelease(root);
    served = {};
    await next.upgrade();
    await next.settled();
    const status = await next.status();
    expect(status).toMatchObject({ installed: true });
    expect(status.error).toBeUndefined();
    expect(status.version).toEqual({ model: 'fake', engine: '1' });
    expect(await next.installed()).toMatchObject({ name: 'fake' });
  });

  it('does not put the pinned engine version on an install that recorded none', async () => {
    const { install, root } = setUp();
    await install.start();
    await install.settled();
    writeFileSync(join(root, 'installed.json'), JSON.stringify({ name: 'fake', label: 'Fake', languages: ['ja'] }));
    const { version } = await nextRelease(root).status();
    expect(version?.model).toBe('fake');
    expect(version?.engine).toBeUndefined();
  });

  it('is left alone by a server run from source on the shared data directory', async () => {
    const { install, root } = setUp();
    await install.start();
    await install.settled();
    const next = nextRelease(root);
    await upgradeLocalSttAtStart(next, { execPath: '/usr/bin/bun', ownDataDir: false });
    await next.settled();
    expect(await next.installed()).toMatchObject({ name: 'fake' });
    await upgradeLocalSttAtStart(next, { execPath: '/usr/bin/bun', ownDataDir: true });
    await next.settled();
    expect(await next.installed()).toMatchObject({ name: 'fake-2' });
  });

  it('is done by the installed binary on the shared data directory', async () => {
    const { install, root } = setUp();
    await install.start();
    await install.settled();
    const next = nextRelease(root);
    await upgradeLocalSttAtStart(next, { execPath: `/usr/local/bin/${IDENTITY.binaryName}`, ownDataDir: false });
    await next.settled();
    expect(await next.installed()).toMatchObject({ name: 'fake-2' });
  });

  it('puts the old install back when a swap was cut off between its renames', async () => {
    const { install, root } = setUp();
    await install.start();
    await install.settled();
    renameSync(root, `${root}.old`);
    const later = nextRelease(root);
    expect(await later.installed()).toMatchObject({ name: 'fake' });
    expect(existsSync(`${root}.old`)).toBe(false);
  });

  it('deletes an old install left beside the new one, and never brings it back', async () => {
    const { install, root } = setUp();
    await install.start();
    await install.settled();
    cpSync(root, `${root}.old`, { recursive: true });
    await install.remove();
    expect(await new LocalSttInstall(null, () => root).installed()).toBeNull();
    expect(existsSync(`${root}.old`)).toBe(false);

    await install.start();
    await install.settled();
    cpSync(root, `${root}.old`, { recursive: true });
    expect(await new LocalSttInstall(null, () => root).installed()).toMatchObject({ name: 'fake' });
    expect(existsSync(`${root}.old`)).toBe(false);
  });
});

it('transcribes with the new install once an upgrade has put it in place', async () => {
  const { install, root } = setUp();
  await install.start();
  await install.settled();
  const next = nextRelease(root, FAKE_ENGINE.replace("'heard '", "'upgraded '"));
  const stt = new LocalStt(next);
  const wav = makeWav(new Int16Array(160));
  expect(await stt.transcribe(wav, [])).toBe('heard 160 -');
  await next.upgrade();
  await next.settled();
  expect(await stt.transcribe(wav, [])).toBe('upgraded 160 -');
  await stt.remove();
});

describe('localSttCatalog', () => {
  it('offers the engine only where it has been run', () => {
    expect(localSttCatalog('linux-x64')).not.toBeNull();
    expect(localSttCatalog('linux-arm64')).toBeNull();
    expect(localSttCatalog('darwin-arm64')).toBeNull();
  });
});
