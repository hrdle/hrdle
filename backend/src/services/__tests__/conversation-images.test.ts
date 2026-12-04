import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConversationMessage } from '../../../../shared/types';
import { externalizeImages } from '../conversation-images';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'conv-images-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const png = Buffer.from('not really a png').toString('base64');

function withImage(mediaType: string, data = png): ConversationMessage[] {
  return [
    { role: 'assistant', content: 'look', toolUse: [{ id: 't1', name: 'Read', input: {} }] },
    { role: 'user', content: '', toolResult: [{ toolUseId: 't1', output: '', images: [{ mediaType, data }] }] },
  ];
}

describe('externalizeImages', () => {
  it('writes a tool image to a file and sends its name instead of its bytes', async () => {
    const [, result] = externalizeImages(withImage('image/png'), dir);
    const image = result.toolResult?.[0].images?.[0];

    expect(image?.data).toBeUndefined();
    expect(image?.filename).toMatch(/^tool-[0-9a-f]{40}\.png$/);
    expect((await readFile(join(dir, image?.filename ?? ''))).toString()).toBe('not really a png');
  });

  it('names an image by its content, so the same image is one file', async () => {
    const a = externalizeImages(withImage('image/png'), dir)[1].toolResult?.[0].images?.[0].filename;
    const b = externalizeImages(withImage('image/png'), dir)[1].toolResult?.[0].images?.[0].filename;

    expect(a).toBe(b);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it('keeps an image of a type the route cannot serve inline', () => {
    const [, result] = externalizeImages(withImage('image/svg+xml'), dir);

    expect(result.toolResult?.[0].images?.[0]).toEqual({ mediaType: 'image/svg+xml', data: png });
  });

  it('writes an image the person attached the same way', async () => {
    const [message] = externalizeImages([{ role: 'user', content: 'this one', images: [{ mediaType: 'image/jpeg', data: png }] }], dir);
    const image = message.images?.[0];

    expect(image?.data).toBeUndefined();
    expect(image?.filename).toMatch(/^tool-[0-9a-f]{40}\.jpg$/);
    expect(message.toolResult).toBeUndefined();
    expect((await readFile(join(dir, image?.filename ?? ''))).toString()).toBe('not really a png');
  });

  it('leaves messages without images as they were', () => {
    const messages: ConversationMessage[] = [{ role: 'user', content: 'hi' }];

    expect(externalizeImages(messages, dir)[0]).toBe(messages[0]);
  });
});
