import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TMP_PATHS } from '../../../shared/identity';
import type { ConversationMessage, ToolResultImage } from '../../../shared/types';

/**
 * Images a tool returned or the person attached, moved out of the conversation
 * and into files served from `/api/images`.
 *
 * A transcript keeps every image an agent looked at as base64, and the chat
 * sends the whole conversation in one WebSocket message on every subscribe and
 * every reconnect. A long session that read screenshots reached 34MB, 31MB of
 * it images: a phone waking on mobile data either never finished receiving it
 * or had the messages after it dropped for backpressure, and showed an empty
 * chat. As URLs the images load lazily, only once scrolled to.
 *
 * Files are named by content hash, so an unchanged image is written once and
 * the name cannot be guessed (the route is unauthenticated, as it is for
 * uploaded screenshots). A file the tmp cleaner removed is written again on
 * the next subscribe.
 */

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

export const TOOL_IMAGE_PREFIX = 'tool-';

function externalize(image: ToolResultImage, dir: string): ToolResultImage {
  const ext = EXTENSIONS[image.mediaType];
  if (!image.data || !ext) return image;
  const hash = new Bun.CryptoHasher('sha256').update(image.data).digest('hex').slice(0, 40);
  const filename = `${TOOL_IMAGE_PREFIX}${hash}.${ext}`;
  try {
    const path = join(dir, filename);
    if (!existsSync(path)) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path, Buffer.from(image.data, 'base64'));
    }
  } catch {
    return image;
  }
  return { mediaType: image.mediaType, filename };
}

export function externalizeImages(messages: ConversationMessage[], dir: string = TMP_PATHS.imagesDir): ConversationMessage[] {
  return messages.map((message) => {
    const inResults = message.toolResult?.some((r) => r.images?.length);
    if (!inResults && !message.images?.length) return message;
    return {
      ...message,
      ...(message.images?.length ? { images: message.images.map((image) => externalize(image, dir)) } : {}),
      ...(inResults && message.toolResult
        ? {
            toolResult: message.toolResult.map((result) =>
              result.images?.length ? { ...result, images: result.images.map((image) => externalize(image, dir)) } : result,
            ),
          }
        : {}),
    };
  });
}

/** The same, on a message the caller owns: one whose images arrive after the message itself. */
export function externalizeImagesInPlace(message: ConversationMessage, dir: string = TMP_PATHS.imagesDir): void {
  for (const holder of [message, ...(message.toolResult ?? [])]) {
    if (holder.images?.some((image) => image.data)) holder.images = holder.images.map((image) => externalize(image, dir));
  }
}
