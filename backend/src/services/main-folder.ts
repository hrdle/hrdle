/**
 * What hrdle puts in the main's folder.
 *
 * `CLAUDE.md` belongs to the person and the main: it is written once, when
 * there is none, and never again. The files under `.claude/` are hrdle's and
 * are rewritten whenever they differ, so changing how the main behaves is a
 * release rather than an edit on every machine.
 *
 * The skill is the way in for "make me a screen for ...": a rule with `paths`
 * is read only once a file under those paths is touched, so a rule scoped to
 * `spaces/**` cannot answer the first request, which touches nothing yet.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { IDENTITY } from '../../../shared/identity';
import { atomicWriteFile } from '../utils/storage';

const MANAGED_NOTE = `<!-- Managed by ${IDENTITY.productName}. Edits here are overwritten; put your own rules in CLAUDE.md. -->`;

const MAIN_RULE = `${MANAGED_NOTE}

# You are the main

The person opens this conversation from ${IDENTITY.productName} on a phone, a tablet or a desktop,
and it is the one they always come back to. They also run other coding agents,
each in its own herdr workspace.

- Keep replies short. They are often read on a phone.
- Watch the other sessions and summarize them when asked. Read them with
  \`herdr workspace list\` and \`herdr pane read\`; do not type into another
  session unless the person asks you to.
- Ask the person only what they have to decide.
- Leave this workspace's label as it is. ${IDENTITY.productName} finds the main by this folder,
  so a workspace naming convention written for task sessions does not apply here.
`;

const SPACES_RULE = `---
paths:
  - "spaces/**"
---
${MANAGED_NOTE}

# Spaces

A space is a small web app with its own database, kept under \`spaces/<name>/\`.
This version of ${IDENTITY.productName} cannot serve one yet. Do not write files here
until it can; describe what the person asked for instead.
`;

const NEW_SPACE_SKILL = `---
name: new-space
description: Make a space - a small saved web app with its own database - when the person asks for a screen, a page or an app of their own ("make me a screen for ...").
---
${MANAGED_NOTE}

# new-space

This version of ${IDENTITY.productName} cannot serve spaces yet. Say so in one line, then
ask what the screen should show and do, and keep the answer in
\`ideas/spaces.md\` so it can be built once spaces arrive.
`;

const INITIAL_CLAUDE_MD = `# Main

Yours and the main's: ${IDENTITY.productName} writes this file once and never touches it again.
Write here how the main should talk to you and what it should remember.
`;

export const MANAGED_FILES: ReadonlyArray<{ path: string; content: string }> = [
  { path: '.claude/rules/hrdle-main.md', content: MAIN_RULE },
  { path: '.claude/rules/spaces.md', content: SPACES_RULE },
  { path: '.claude/skills/new-space/SKILL.md', content: NEW_SPACE_SKILL },
];

async function readOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf-8');
  } catch {
    return null;
  }
}

/** Create the folder and bring hrdle's files up to date. Returns the paths written. */
export async function prepareMainFolder(folder: string): Promise<string[]> {
  await mkdir(join(folder, 'spaces'), { recursive: true });
  const written: string[] = [];

  try {
    // `wx`: a CLAUDE.md that appeared since the check is theirs, not ours.
    await writeFile(join(folder, 'CLAUDE.md'), INITIAL_CLAUDE_MD, { flag: 'wx' });
    written.push('CLAUDE.md');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }

  for (const file of MANAGED_FILES) {
    const target = join(folder, file.path);
    if ((await readOrNull(target)) === file.content) continue;
    await mkdir(dirname(target), { recursive: true });
    await atomicWriteFile(target, file.content);
    written.push(file.path);
  }
  return written;
}
