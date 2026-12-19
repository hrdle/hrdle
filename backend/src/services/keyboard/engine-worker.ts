/**
 * The conversion model, run in a worker of its own. wllama is written for a
 * browser and reads `location` when it starts its own wasm worker; the
 * stand-in it needs is set here, where nothing else of the server can see it.
 */

import { Wllama } from '@wllama/wllama';
import wasmPath from '@wllama/wllama/esm/wasm/wllama.wasm' with { type: 'file' };
import { KANA_KANJI_LOAD, type CompletionResult, stopStrings } from '../../../../shared/kana-kanji';

declare const self: Worker;

const scope = globalThis as { location?: unknown };
scope.location ??= new URL('file:///');

export type EngineCall =
  | { type: 'load'; modelPath: string }
  | { type: 'complete'; prompt: string; maxTokens: number; logprobs?: number };

export type EngineRequest = EngineCall & { id: number };

export type EngineReply = { id: number; ok: true; result?: CompletionResult } | { id: number; ok: false; error: string };

let wllama: Wllama | null = null;

async function load(modelPath: string) {
  // Handed over as bytes: inside a compiled binary the wasm is not a file
  // wllama's own worker could open by path.
  const wasm = URL.createObjectURL(new Blob([await Bun.file(wasmPath).arrayBuffer()], { type: 'application/wasm' }));
  const next = new Wllama(
    { default: wasm },
    {
      suppressNativeLog: true,
      // Its own log prints the model's whole metadata on every load.
      logger: { debug: () => {}, log: () => {}, warn: console.warn, error: console.error },
      // Nothing is downloaded or cached by wllama here; these keep it from
      // looking for browser storage that does not exist.
      cacheManager: {} as never,
      modelManager: {} as never,
    },
  );
  // A BunFile is a Blob, so the file is read once, straight into wllama's heap.
  await next.loadModel([Bun.file(modelPath)], { ...KANA_KANJI_LOAD });
  wllama = next;
}

async function complete(prompt: string, maxTokens: number, logprobs?: number): Promise<CompletionResult> {
  if (!wllama) throw new Error('model not loaded');
  const res = await wllama.createCompletion({
    prompt,
    max_tokens: maxTokens,
    temperature: 0,
    stop: stopStrings(),
    ...(logprobs ? { logprobs } : {}),
  });
  const choice = res.choices[0];
  const steps = (choice.logprobs as unknown as { content?: CompletionResult['steps'] } | null)?.content;
  return { text: choice.text, steps };
}

self.onmessage = async (event: MessageEvent<EngineRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'load') {
      await load(req.modelPath);
      self.postMessage({ id: req.id, ok: true } satisfies EngineReply);
    } else {
      const result = await complete(req.prompt, req.maxTokens, req.logprobs);
      self.postMessage({ id: req.id, ok: true, result } satisfies EngineReply);
    }
  } catch (err) {
    self.postMessage({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies EngineReply);
  }
};
