import wasmPath from '@wllama/wllama/esm/wasm/wllama.wasm' with { type: 'file' };
import { Hono } from 'hono';
import { z } from 'zod';
import { KANA_KANJI_MODEL } from '../../../shared/kana-kanji';
import { serverEngine } from '../services/keyboard/engine';
import { ModelUnavailable, kanaKanjiModel } from '../services/keyboard/model';

export const keyboard = new Hono();

/** Both are fixed by the revision and the package version, so a browser keeps them for good. */
const IMMUTABLE = 'private, max-age=31536000, immutable';

keyboard.get('/model', async (c) => {
  try {
    const path = await kanaKanjiModel.ensure();
    return new Response(Bun.file(path), {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': IMMUTABLE,
        ETag: `"${KANA_KANJI_MODEL.revision}"`,
      },
    });
  } catch (err) {
    if (err instanceof ModelUnavailable) return c.json({ error: err.message }, 503);
    throw err;
  }
});

/** The browser's engine, served from the copy the server runs, so the two cannot drift apart. */
keyboard.get('/engine.wasm', () =>
  new Response(Bun.file(wasmPath), {
    headers: { 'Content-Type': 'application/wasm', 'Cache-Control': IMMUTABLE },
  }),
);

const ConvertSchema = z.object({
  reading: z.string().min(1).max(64),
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
