/**
 * Conversion on the server, for a browser whose own engine failed its
 * self-test or could not start. One worker holds the model while it is in
 * use and is let go after a while without requests, since an idle model is
 * memory nobody is using.
 */

import {
  type Complete,
  type CompletionRequest,
  type CompletionResult,
  convertReading,
  moreCandidates,
} from '../../../../shared/kana-kanji';
import type { EngineCall, EngineReply, EngineRequest } from './engine-worker';
import { type KanaKanjiModel, kanaKanjiModel } from './model';

const IDLE_MS = 10 * 60_000;

/**
 * In the compiled binary every module's `import.meta.url` is the binary's own,
 * and the worker is the second entry point `scripts/build.sh` gives, named by
 * its path from `src/`.
 */
function workerUrl(): string {
  if (import.meta.url.includes('/$bunfs/')) return './services/keyboard/engine-worker.ts';
  return new URL('./engine-worker.ts', import.meta.url).href;
}

type Pending = { resolve: (r: EngineReply) => void };

export class ServerEngine {
  private worker: Worker | null = null;
  private loaded: Promise<void> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Calls run one at a time: the model has one context. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly model: KanaKanjiModel = kanaKanjiModel) {}

  private send(req: EngineCall): Promise<EngineReply> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error('engine not started'));
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, { resolve });
      worker.postMessage({ ...req, id } as EngineRequest);
    });
  }

  private start(): Promise<void> {
    if (this.loaded) return this.loaded;
    this.loaded = (async () => {
      const modelPath = await this.model.ensure();
      const worker = new Worker(workerUrl());
      worker.onmessage = (event: MessageEvent<EngineReply>) => {
        const p = this.pending.get(event.data.id);
        this.pending.delete(event.data.id);
        p?.resolve(event.data);
      };
      worker.onerror = (event) => {
        console.error('keyboard: conversion worker failed:', event.message);
        this.stop();
      };
      this.worker = worker;
      const reply = await this.send({ type: 'load', modelPath });
      if (!reply.ok) throw new Error(reply.error);
    })().catch((err) => {
      this.stop();
      throw err;
    });
    return this.loaded;
  }

  stop(): void {
    this.worker?.terminate();
    this.worker = null;
    this.loaded = null;
    for (const p of this.pending.values()) p.resolve({ id: 0, ok: false, error: 'engine stopped' });
    this.pending.clear();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), IDLE_MS);
    this.idleTimer.unref?.();
  }

  private readonly complete: Complete = (req: CompletionRequest) => {
    const run = this.queue.then(async (): Promise<CompletionResult> => {
      await this.start();
      this.touch();
      const reply = await this.send({ type: 'complete', ...req });
      if (!reply.ok) throw new Error(reply.error);
      return reply.result ?? { text: '' };
    });
    this.queue = run.catch(() => {});
    return run;
  };

  convert(reading: string, before: string): Promise<string[]> {
    return convertReading(this.complete, reading, before);
  }

  more(reading: string, before: string): Promise<string[]> {
    return moreCandidates(this.complete, reading, before);
  }
}

export const serverEngine = new ServerEngine();
