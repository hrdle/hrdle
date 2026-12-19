/**
 * The conversion model on this machine: fetched from its publisher the first
 * time anyone asks, checked against the digest pinned in `shared/kana-kanji`,
 * and kept in the data directory with its pre-tokenizer renamed.
 *
 * The rename is the whole patch. zenz names its pre-tokenizer
 * `gpt2-small-japanese-char`, which llama.cpp (and wllama, built from it) does
 * not know and refuses to load; its tokenizer is plain per-character, which is
 * what `default` does. The file is kept here rather than shipped, so Hrdle
 * itself never redistributes the changed model.
 */

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KANA_KANJI_MODEL, KANA_KANJI_MODEL_URL } from '../../../../shared/kana-kanji';
import { getDataDir } from '../../utils/storage';
import { setGgufString } from './gguf';

export interface ModelDownload {
  url: string;
  bytes: number;
  sha256: string;
  revision: string;
}

const PINNED: ModelDownload = {
  url: KANA_KANJI_MODEL_URL,
  bytes: KANA_KANJI_MODEL.bytes,
  sha256: KANA_KANJI_MODEL.sha256,
  revision: KANA_KANJI_MODEL.revision,
};

/** A download that has sent nothing for this long has stalled. */
const STALL_MS = 60_000;
/** After a failure, the next request waits this long before fetching again. */
const RETRY_AFTER_MS = 60_000;

export class ModelUnavailable extends Error {}

export class KanaKanjiModel {
  private pending: Promise<string> | null = null;
  private failedAt = 0;
  private failure: string | null = null;

  constructor(
    private readonly download: ModelDownload = PINNED,
    private readonly root = () => join(getDataDir(), 'keyboard'),
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now = () => Date.now(),
  ) {}

  /** Named by revision, so a newer pin is fetched beside the old one rather than mistaken for it. */
  path(): string {
    return join(this.root(), `zenz-${this.download.revision.slice(0, 12)}.gguf`);
  }

  async ready(): Promise<boolean> {
    try {
      return (await stat(this.path())).isFile();
    } catch {
      return false;
    }
  }

  /** The model's path, fetching it first if this machine has none. */
  async ensure(): Promise<string> {
    if (await this.ready()) return this.path();
    if (this.pending) return this.pending;
    if (this.failure && this.now() - this.failedAt < RETRY_AFTER_MS) {
      throw new ModelUnavailable(this.failure);
    }
    this.pending = this.fetchAndStore()
      .then((path) => {
        this.failure = null;
        return path;
      })
      .catch((err) => {
        this.failure = err instanceof Error ? err.message : String(err);
        this.failedAt = this.now();
        throw new ModelUnavailable(this.failure);
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  private async fetchAndStore(): Promise<string> {
    const { url, bytes, sha256 } = this.download;
    const stalled = new AbortController();
    let timer = setTimeout(() => stalled.abort(), STALL_MS);
    const body = new Uint8Array(bytes);
    let received = 0;
    try {
      const res = await this.fetchImpl(url, { signal: stalled.signal });
      if (!res.ok || !res.body) throw new Error(`${url} answered ${res.status}`);
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(timer);
        timer = setTimeout(() => stalled.abort(), STALL_MS);
        if (received + chunk.length > bytes) throw new Error(`${url} is larger than the pinned model`);
        body.set(chunk, received);
        received += chunk.length;
      }
    } finally {
      clearTimeout(timer);
    }
    if (received !== bytes || createHash('sha256').update(body).digest('hex') !== sha256) {
      throw new Error(`${url} is not the model this version expects`);
    }
    const patched = setGgufString(body, 'tokenizer.ggml.pre', 'default');
    const path = this.path();
    await mkdir(this.root(), { recursive: true });
    const temp = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    try {
      await writeFile(temp, patched);
      await rename(temp, path);
    } catch (err) {
      await unlink(temp).catch(() => {});
      throw err;
    }
    console.log(`keyboard: conversion model stored at ${path}`);
    await this.removeOthers(path);
    return path;
  }

  /** A model pinned by an earlier version is 21MB nothing will read again. */
  private async removeOthers(keep: string): Promise<void> {
    const names = await readdir(this.root()).catch(() => [] as string[]);
    for (const name of names) {
      const path = join(this.root(), name);
      if (path !== keep && /^zenz-.*\.gguf$/.test(name)) await unlink(path).catch(() => {});
    }
  }
}

export const kanaKanjiModel = new KanaKanjiModel();
