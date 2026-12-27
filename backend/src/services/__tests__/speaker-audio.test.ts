import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firstInPlaylist, parseRange, SpeakerAudio } from '../speaker-audio';

const dir = mkdtempSync(join(tmpdir(), 'speaker-'));
const song = join(dir, 'song.mp3');
const bytes = new Uint8Array(1000).map((_, i) => i % 251);
writeFileSync(song, bytes);
writeFileSync(join(dir, 'notes.txt'), 'x');

let radioOpen = 0;
let radioCut = false;
const site: Bun.Server<undefined> = Bun.serve({
  port: 0,
  fetch(req): Response {
    const path = new URL(req.url).pathname;
    const typed = (type: string, body: BodyInit = 'x') => new Response(body, { headers: { 'Content-Type': type } });
    switch (path) {
      case '/file.mp3': {
        const m = /bytes=(\d+)-/.exec(req.headers.get('range') ?? '');
        if (!m) return typed('audio/mpeg', bytes);
        return new Response(bytes.slice(Number(m[1])), {
          status: 206,
          headers: { 'Content-Type': 'audio/mpeg', 'Content-Range': `bytes ${m[1]}-999/1000` },
        });
      }
      case '/radio': {
        radioOpen++;
        let timer: Timer;
        return new Response(
          new ReadableStream({
            start(c) {
              timer = setInterval(() => {
                if (radioCut) {
                  clearInterval(timer);
                  c.close();
                } else c.enqueue(bytes);
              }, 5);
            },
            cancel() {
              clearInterval(timer);
              radioOpen--;
            },
          }),
          { headers: { 'Content-Type': 'audio/aac; charset=x', 'icy-name': 'Test FM' } },
        );
      }
      case '/list.m3u':
        return typed('audio/x-mpegurl', `#EXTM3U\n#EXTINF:-1,Test\nhttp://localhost:${site.port}/radio\n`);
      case '/loop.pls':
        return typed('audio/x-scpls', `[playlist]\nFile1=http://localhost:${site.port}/loop.pls\n`);
      case '/hls.m3u8':
        return typed('application/vnd.apple.mpegurl', '#EXTM3U\n#EXT-X-TARGETDURATION:6\nhttp://a/1.ts\n');
      case '/page':
        return typed('text/html');
      case '/film':
        return typed('video/mp4');
      default:
        return new Response('gone', { status: 404 });
    }
  },
});
const at = (path: string) => `http://localhost:${site.port}${path}`;

const audio = new SpeakerAudio(1000);
const phone = Bun.serve({ port: 0, fetch: (req) => audio.serve(new URL(req.url).pathname.slice(1), req) });
const get = (id: string, range?: string, signal?: AbortSignal) =>
  fetch(`http://localhost:${phone.port}/${id}`, { headers: range ? { Range: range } : {}, signal });
const refused = (source: string) =>
  audio.offer(source).then(
    () => 'offered',
    (err: { code: string }) => err.code,
  );

afterAll(() => {
  site.stop(true);
  phone.stop(true);
  rmSync(dir, { recursive: true });
});

describe('what the phone is handed', () => {
  test('a file, whole or from the middle', async () => {
    const { audio: id, title, live } = await audio.offer(song);
    expect({ title, live }).toEqual({ title: 'song.mp3', live: false });
    const whole = await get(id);
    expect(whole.headers.get('content-length')).toBe('1000');
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(bytes);
    const part = await get(id, 'bytes=900-');
    expect([part.status, part.headers.get('content-range')]).toEqual([206, 'bytes 900-999/1000']);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes.slice(900));
    expect((await get(id, 'bytes=1000-')).status).toBe(416);
  });

  test('a file on the web, with its length and range', async () => {
    const { audio: id, live } = await audio.offer(at('/file.mp3'), 'Named');
    expect(live).toBe(false);
    const whole = await get(id);
    expect(whole.headers.get('content-length')).toBe('1000');
    await whole.arrayBuffer();
    const part = await get(id, 'bytes=990-');
    expect([part.status, part.headers.get('content-range')]).toEqual([206, 'bytes 990-999/1000']);
    expect((await part.arrayBuffer()).byteLength).toBe(10);
  });

  test('a radio, closed at its end when the phone goes, and broken off when it stops', async () => {
    const { audio: id, title, live } = await audio.offer(at('/list.m3u'));
    expect({ title, live }).toEqual({ title: 'Test FM', live: true });
    const until = async (count: number) => {
      for (let i = 0; i < 200 && radioOpen !== count; i++) await Bun.sleep(10);
      expect(radioOpen).toBe(count);
    };
    await until(0);
    const leave = new AbortController();
    const res = await get(id, undefined, leave.signal);
    expect(res.headers.get('content-type')).toBe('audio/aac');
    await res.body?.getReader().read();
    await until(1);
    leave.abort();
    await until(0);

    const again = await get(id);
    radioCut = true;
    expect(again.arrayBuffer()).rejects.toThrow();
  });

  test('nothing but audio, and nothing it was not offered', async () => {
    for (const path of ['/page', '/film', '/hls.m3u8', '/loop.pls', '/missing']) expect(await refused(at(path))).toBe('cannot-play');
    expect(await refused(join(dir, 'notes.txt'))).toBe('cannot-play');
    expect(await refused(join(dir, 'none.mp3'))).toBe('cannot-play');
    expect(await refused(dir)).toBe('cannot-play');
    for (const source of ['song.mp3', 'ftp://a/b.mp3', 'file:///etc/x.mp3']) expect(await refused(source)).toBe('invalid');
    expect((await get('nope')).status).toBe(404);
  });

  test('keeps only the last few', async () => {
    const own = new SpeakerAudio();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await own.offer(song)).audio);
    const status = async (id: string) => (await own.serve(id, new Request('http://a/'))).status;
    expect([await status(ids[0]), await status(ids[1]), await status(ids[4])]).toEqual([404, 200, 200]);
  });
});

test('reads ranges and playlists', () => {
  expect(parseRange('bytes=0-0', 10)).toEqual([0, 1]);
  expect(parseRange('bytes=-3', 10)).toEqual([7, 10]);
  expect(parseRange('bytes=5-99', 10)).toEqual([5, 10]);
  expect(parseRange('bytes=0-1,3-4', 10)).toBeNull();
  expect(parseRange(null, 10)).toBeNull();
  expect(firstInPlaylist('[playlist]\r\nFile1=https://a.example/x\r\n')).toBe('https://a.example/x');
  expect(firstInPlaylist('#EXTM3U\nlocal.mp3')).toBeNull();
});
