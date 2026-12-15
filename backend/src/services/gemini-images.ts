import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { IDENTITY, TMP_PATHS } from '../../../shared/identity';
import type { ToolResultImage } from '../../../shared/types';

/**
 * Images attached to a prompt for Gemini CLI. A pasted path becomes an
 * `@path`, and 0.73.0 skips every image named that way ("1 ignored"); outside
 * the project it asks first as well. The model does open an image it is told
 * the path of, and may read the directory Gemini keeps for the project without
 * asking, so a copy goes there and the prompt names it, one to a line ahead of
 * the text. The words ahead of the path keep the paste from being a path alone.
 */
const DIR = `${IDENTITY.tmpPrefix}-images`;
const LABEL = 'Attached image: ';
const ATTACHED = new RegExp(`^${LABEL}(/[^\\n]*/${DIR}/([\\w.-]+\\.(png|jpe?g|gif|webp)))(?:\\n|$)`, 'i');
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** The prompt as Gemini is to be given it. An image that cannot be copied is named where it is. */
export function promptWithGeminiImages(tempDir: string | undefined, text: string, images: string[]): string {
  const dir = tempDir && join(tempDir, DIR);
  const lines = images.map((image) => {
    if (!dir) return LABEL + image;
    const copy = join(dir, basename(image));
    try {
      mkdirSync(dir, { recursive: true });
      copyFileSync(image, copy);
      return LABEL + copy;
    } catch (error) {
      console.warn('[gemini] could not copy an image for the prompt:', error);
      return LABEL + image;
    }
  });
  if (dir) prune(dir);
  return [...lines, text].filter(Boolean).join('\n');
}

function prune(dir: string): void {
  try {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).mtimeMs < Date.now() - KEEP_MS) rmSync(path);
    }
  } catch {
    // Left for the next attachment.
  }
}

/** A prompt's attached images, by path, and the words after them. */
export function splitAttachedImages(prompt: string): { paths: string[]; text: string } {
  const paths: string[] = [];
  let text = prompt;
  for (let m = ATTACHED.exec(text); m; m = ATTACHED.exec(text)) {
    paths.push(m[1]!);
    text = text.slice(m[0].length);
  }
  return { paths, text };
}

/** An attached image where `/api/images` serves it, put back from Gemini's copy when it has gone. */
export function attachedImage(path: string, dir: string = TMP_PATHS.imagesDir): ToolResultImage | undefined {
  const name = basename(path);
  const served = join(dir, name);
  try {
    if (!existsSync(served)) {
      if (!existsSync(path)) return undefined;
      mkdirSync(dir, { recursive: true });
      copyFileSync(path, served);
    }
  } catch {
    return undefined;
  }
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return { mediaType: `image/${ext === 'jpg' ? 'jpeg' : ext}`, filename: name };
}
