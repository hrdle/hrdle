import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { IDENTITY, TMP_PATHS } from '../../../shared/identity';
import type { ToolResultImage } from '../../../shared/types';

/**
 * Images attached to a prompt for Sakana Code. Its terminal takes no pasted
 * image, and its policy refuses to read one outside the project in every mode
 * but full access, so a copy goes into the directory it keeps in the project
 * and the prompt names that, one path to a line ahead of the text.
 */
const DIR = `${IDENTITY.tmpPrefix}-images`;
const ATTACHED = new RegExp(`^/[^\\n]*?/\\.sakana/${DIR}/([\\w.-]+\\.(png|jpe?g|gif|webp))(?:\\s+|$)`, 'i');
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

function imageDir(project: string): string {
  return join(project, '.sakana', DIR);
}

/** The prompt as Sakana is to be given it. An image that cannot be copied is named where it is. */
export function promptWithImages(project: string, text: string, images: string[]): string {
  const dir = imageDir(project);
  const paths = images.map((image) => {
    const copy = join(dir, basename(image));
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, '.gitignore'), '*\n');
      copyFileSync(image, copy);
      return copy;
    } catch (error) {
      console.warn('[sakana] could not copy an image into the project:', error);
      return image;
    }
  });
  prune(dir);
  return [...paths, text].filter(Boolean).join('\n');
}

function prune(dir: string): void {
  try {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (name !== '.gitignore' && statSync(path).mtimeMs < Date.now() - KEEP_MS) rmSync(path);
    }
  } catch {
    // Left for the next attachment.
  }
}

/** A prompt's attached images, by file name, and the words after them. */
export function splitAttachedImages(prompt: string): { names: string[]; text: string } {
  const names: string[] = [];
  let text = prompt;
  for (let m = ATTACHED.exec(text); m; m = ATTACHED.exec(text)) {
    names.push(m[1]!);
    text = text.slice(m[0].length);
  }
  return { names, text };
}

/** An attached image where `/api/images` serves it, put back from the project's copy when it has gone. */
export function attachedImage(project: string, name: string, dir: string = TMP_PATHS.imagesDir): ToolResultImage | undefined {
  const served = join(dir, name);
  const copy = join(imageDir(project), name);
  try {
    if (!existsSync(served)) {
      if (!existsSync(copy)) return undefined;
      mkdirSync(dir, { recursive: true });
      copyFileSync(copy, served);
    }
  } catch {
    return undefined;
  }
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return { mediaType: `image/${ext === 'jpg' ? 'jpeg' : ext}`, filename: name };
}
