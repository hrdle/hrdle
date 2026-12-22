import wasmPath from '@wllama/wllama/esm/wasm/wllama.wasm' with { type: 'file' };
import { Hono } from 'hono';
import { z } from 'zod';
import { MAX_READING } from '../../../shared/kana-kanji';
import type { EnglishWords } from '../../../shared/english-words';
import { serverEngine } from '../services/keyboard/engine';
import { englishWordHistory } from '../services/keyboard/english-words';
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
