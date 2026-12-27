/**
 * What the phone plays, handed to it by this server: an audio file here, or a
 * stream from the web passed through.
 *
 * The phone opens nothing but its own server, so a stream comes by here even
 * though the phone could reach most of them itself. Only audio is taken: a web
 * page, a video and a video site's address are refused.
 */

import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';
import { IDENTITY } from '../../../shared/identity';
import { LanError } from './lan-relay';

const FILE_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
};

const PLAYLIST = /mpegurl|scpls/;
/** Some stations and file hosts say no more than that it is bytes. */
const AUDIO = /^(audio\/|application\/(ogg|octet-stream)$)/;

/** Enough for one that failed to start not to take away what still plays. */
const KEPT = 4;

type Source = { kind: 'file'; path: string; type: string } | { kind: 'url'; url: string; live: boolean };

const typeOf = (res: Response) => (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();

const cannot = (why: string) => new LanError('cannot-play', why);

/** The first address in an .m3u or .pls, or null. */
export function firstInPlaylist(text: string): string | null {
  for (const row of text.split(/\r?\n/)) {
    const url = /^(?:File\d+=)?(https?:\/\/\S+)$/i.exec(row.trim())?.[1];
    if (url) return url;
  }
  return null;
}

/** `bytes=a-b` as [from, to), or null when it is not one this answers. */
export function parseRange(header: string | null, size: number): [number, number] | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) return Number(m[2]) === 0 ? 'unsatisfiable' : [Math.max(0, size - Number(m[2])), size];
  const from = Number(m[1]);
  const to = m[2] ? Math.min(size, Number(m[2]) + 1) : size;
  return from >= size || to <= from ? 'unsatisfiable' : [from, to];
}

export class SpeakerAudio {
  private readonly offered = new Map<string, Source>();

  constructor(private readonly connectMs = 10_000) {}

  /** Checks that it is audio before the phone is told of it. */
  async offer(source: string, title?: string): Promise<{ audio: string; title: string; live: boolean }> {
    const { found, name } = isAbsolute(source) ? await this.file(source) : await this.web(source);
    const audio = randomUUID();
    this.offered.set(audio, found);
    for (const old of [...this.offered.keys()].slice(0, -KEPT)) this.offered.delete(old);
    return { audio, title: (title ?? name).slice(0, 200), live: found.kind === 'url' && found.live };
  }

  async serve(id: string, req: Request): Promise<Response> {
    const source = this.offered.get(id);
    if (!source) return new Response('Not offered', { status: 404 });
    if (req.method !== 'GET') return new Response('GET only', { status: 405 });
    return source.kind === 'file' ? this.sendFile(source, req) : this.relay(source, req);
  }

  private async file(path: string): Promise<{ found: Source; name: string }> {
    const type = FILE_TYPES[extname(path).toLowerCase()];
    if (!type) throw cannot(`not an audio file this plays (${Object.keys(FILE_TYPES).join(' ')})`);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw cannot('no such file on the server');
    return { found: { kind: 'file', path, type }, name: basename(path) };
  }

  private async web(source: string): Promise<{ found: Source; name: string }> {
    let url = source;
    for (let hop = 0; hop < 2; hop++) {
      if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
        throw new LanError('invalid', 'the source must be an absolute path on the server or an http(s) URL');
      }
      const stop = new AbortController();
      try {
        const res = await this.connect(url, stop, null).catch(() => {
          throw cannot('the address does not answer');
        });
        if (!res.ok) throw cannot(`the address answers HTTP ${res.status}`);
        const type = typeOf(res);
        if (PLAYLIST.test(type) || /\.(m3u8?|pls)$/i.test(new URL(url).pathname)) {
          const text = (await res.text()).slice(0, 64 * 1024);
          if (text.includes('#EXT-X-')) throw cannot('an HLS stream (.m3u8) is not supported');
          const first = firstInPlaylist(text);
          if (!first) throw cannot('the playlist names no address');
          url = first;
          continue;
        }
        if (!AUDIO.test(type)) throw cannot(`the address gives ${type || 'no type'}, not audio`);
        const name = res.headers.get('icy-name')?.trim() || new URL(url).hostname;
        return { found: { kind: 'url', url, live: !res.headers.has('content-length') }, name };
      } finally {
        stop.abort();
      }
    }
    throw cannot('the playlist leads to another playlist');
  }

  /** The limit is on the answer's headers; the body may go on for hours. */
  private async connect(url: string, stop: AbortController, range: string | null): Promise<Response> {
    const timer = setTimeout(() => stop.abort(), this.connectMs);
    try {
      return await fetch(url, {
        signal: stop.signal,
        // Some stations refuse Bun's own name.
        headers: { 'User-Agent': IDENTITY.productName, 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) },
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private sendFile(source: { path: string; type: string }, req: Request): Response {
    const file = Bun.file(source.path);
    const headers: Record<string, string> = { 'Content-Type': source.type, 'Accept-Ranges': 'bytes' };
    const range = parseRange(req.headers.get('range'), file.size);
    if (range === 'unsatisfiable') {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } });
    }
    if (!range) return new Response(file, { headers });
    const [from, to] = range;
    headers['Content-Range'] = `bytes ${from}-${to - 1}/${file.size}`;
    return new Response(file.slice(from, to), { status: 206, headers });
  }

  private async relay(source: { url: string; live: boolean }, req: Request): Promise<Response> {
    const stop = new AbortController();
    req.signal.addEventListener('abort', () => stop.abort());
    let res: Response;
    try {
      res = await this.connect(source.url, stop, source.live ? null : req.headers.get('range'));
    } catch {
      return new Response('The source does not answer', { status: 502 });
    }
    // Any refusal by the source is worth another try, and the app gives up on
    // a 4xx, which from here means the audio is no longer offered.
    if (!res.ok || !res.body) {
      stop.abort();
      return new Response('The source refused', { status: res.status === 416 ? 416 : 502 });
    }
    const headers = new Headers({ 'Content-Type': typeOf(res) || 'application/octet-stream' });
    for (const name of ['content-length', 'content-range', 'accept-ranges']) {
      const value = res.headers.get(name);
      if (value && !source.live) headers.set(name, value);
    }
    return new Response(source.live ? endless(res.body, stop) : res.body, { status: res.status, headers });
  }
}

/** A radio that ends has been cut off. Passed on as a broken answer, not a
 *  complete one, it is what makes the app connect again. */
function endless(body: ReadableStream<Uint8Array>, stop: AbortController): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.error(new Error('the stream was cut off'));
      else controller.enqueue(value);
    },
    cancel() {
      stop.abort();
    },
  });
}

export const speakerAudio = new SpeakerAudio();
