import wasmPath from '@wllama/wllama/esm/wasm/wllama.wasm' with { type: 'file' };
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { MAX_READING } from '../../../shared/kana-kanji';
import { LearnedChangeSchema, type LearnedWords } from '../../../shared/learned-words';
import type { EnglishWords } from '../../../shared/english-words';
import { type KeyComboCount, KeyComboUseSchema } from '../../../shared/key-combos';
import { serverEngine } from '../services/keyboard/engine';
import { englishWordHistory } from '../services/keyboard/english-words';
import { keyCombos } from '../services/keyboard/key-combos';
import { learnedWords } from '../services/keyboard/learned-words';
import dictionaryPath from '../services/keyboard/mozc-words.txt.gz' with { type: 'file' };
import mozcDataPath from '../services/keyboard/mozc/mozc.data.gz' with { type: 'file' };
import mozcScriptPath from '../services/keyboard/mozc/mozc_web.js.gz' with { type: 'file' };
import mozcWasmPath from '../services/keyboard/mozc/mozc_web.wasm.gz' with { type: 'file' };
import { ModelUnavailable, kanaKanjiModel } from '../services/keyboard/model';

export const keyboard = new Hono();

keyboard.get('/model', async (c) => {
  try {
    const path = await kanaKanjiModel.ensure();
    return new Response(Bun.file(path), {
      headers: {
        'Content-Type': 'application/octet-stream',
        // The page keeps it in Cache Storage; a second copy in the HTTP cache would double 21MB.
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    if (err instanceof ModelUnavailable) return c.json({ error: err.message }, 503);
    throw err;
  }
});

let wasmTag: Promise<string> | null = null;

/**
 * The browser's engine, served from the copy the server runs. Revalidated on
 * every load against a tag of its bytes, because a cached copy from before an
 * upgrade would run beside the newer JavaScript that loads it.
 */
keyboard.get('/engine.wasm', async (c) => {
  wasmTag ??= Bun.file(wasmPath)
    .arrayBuffer()
    .then((bytes) => `"${Bun.hash(bytes).toString(16)}"`);
  const tag = await wasmTag;
  const headers = { 'Cache-Control': 'private, no-cache', ETag: tag };
  if (c.req.header('If-None-Match') === tag) return new Response(null, { status: 304, headers });
  return new Response(Bun.file(wasmPath), { headers: { ...headers, 'Content-Type': 'application/wasm' } });
});

/**
 * The word list, gzipped as it is kept: the browser unpacks it off the page's
 * thread. The page asks for it by revision, so its copy never needs checking.
 */
keyboard.get('/dictionary', () => {
  return new Response(Bun.file(dictionaryPath), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Encoding': 'gzip',
      'Cache-Control': 'private, max-age=31536000, immutable',
    },
  });
});

const MOZC_FILES: Record<string, string> = {
  'mozc_web.js': mozcScriptPath,
  'mozc_web.wasm': mozcWasmPath,
  'mozc.data': mozcDataPath,
};
let mozcRev: Promise<string> | null = null;

/** Which build of Mozc's converter this server has, by its bytes. */
keyboard.get('/mozc', async (c) => {
  mozcRev ??= Promise.all(Object.values(MOZC_FILES).map((path) => Bun.file(path).arrayBuffer())).then((files) =>
    Bun.hash(files.map((bytes) => Bun.hash(bytes).toString(16)).join()).toString(16),
  );
  return c.json({ rev: await mozcRev }, 200, { 'Cache-Control': 'no-store' });
});

/** Gzipped as they are kept, and said to be nothing else: the page keeps them so and unpacks them itself. */
keyboard.get('/mozc/:name', (c) => {
  const path = Object.hasOwn(MOZC_FILES, c.req.param('name')) ? MOZC_FILES[c.req.param('name')] : undefined;
  if (!path) return c.json({ error: 'no such file' }, 404);
  return new Response(Bun.file(path), { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
});

keyboard.get('/words', async (c) => {
  try {
    const body: EnglishWords = { words: await englishWordHistory.words() };
    return c.json(body, 200, { 'Cache-Control': 'no-store' });
  } catch (err) {
    console.error('keyboard: the sent history could not be read:', err);
    return c.json({ error: 'history could not be read' }, 500);
  }
});

const ConvertSchema = z.object({
  // Longer than a reading is converted, so an overlong one answers as kana rather than an error.
  reading: z
    .string()
    .min(1)
    .max(MAX_READING * 2),
  before: z.string().max(400).default(''),
  more: z.boolean().optional(),
});

keyboard.post('/convert', async (c) => {
  const parsed = ConvertSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid request' }, 400);
  const { reading, before, more } = parsed.data;
  try {
    const candidates = more ? await serverEngine.more(reading, before) : await serverEngine.convert(reading, before);
    return c.json({ candidates });
  } catch (err) {
    if (err instanceof ModelUnavailable) return c.json({ error: err.message }, 503);
    console.error('keyboard: conversion failed:', err);
    return c.json({ error: 'conversion failed' }, 500);
  }
});

/** The words themselves stay out of the log, and out of URLs, which the log carries. */
function learnedFailed(c: Context, err: unknown) {
  console.error('keyboard: learned words:', err instanceof Error ? err.message : 'failed');
  return c.json({ error: 'learned words are not available' }, 500);
}

keyboard.get('/learned', async (c) => {
  try {
    const body: LearnedWords = { words: [...(await learnedWords.words())] };
    return c.json(body, 200, { 'Cache-Control': 'no-store' });
  } catch (err) {
    return learnedFailed(c, err);
  }
});

keyboard.delete('/learned', async (c) => {
  try {
    await learnedWords.clear();
    return c.json({ success: true });
  } catch (err) {
    return learnedFailed(c, err);
  }
});

keyboard.post('/learned/changes', async (c) => {
  const parsed = LearnedChangeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid request' }, 400);
  try {
    await learnedWords.apply(parsed.data);
    return c.json({ success: true }, 201);
  } catch (err) {
    return learnedFailed(c, err);
  }
});

keyboard.delete('/learned/changes/:id', async (c) => {
  try {
    if (await learnedWords.undo(c.req.param('id'))) return c.json({ success: true });
    return c.json({ error: 'no such change' }, 404);
  } catch (err) {
    return learnedFailed(c, err);
  }
});

keyboard.get('/combos', async (c) => {
  try {
    const body: { combos: KeyComboCount[] } = { combos: await keyCombos.counts() };
    return c.json(body, 200, { 'Cache-Control': 'no-store' });
  } catch (err) {
    console.error('keyboard: key combinations:', err);
    return c.json({ error: 'key combinations are not available' }, 500);
  }
});

keyboard.post('/combos', async (c) => {
  const parsed = KeyComboUseSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid request' }, 400);
  try {
    await keyCombos.used(parsed.data);
    return c.json({ success: true }, 201);
  } catch (err) {
    console.error('keyboard: key combinations:', err);
    return c.json({ error: 'key combinations are not available' }, 500);
  }
});
