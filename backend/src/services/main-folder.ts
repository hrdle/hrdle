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
 * `spaces/**` cannot answer the first request, which touches nothing yet. Both
 * carry the same contract, because either may be the only one read.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { IDENTITY } from '../../../shared/identity';
import { atomicWriteFile } from '../utils/storage';
import { SPACE_SCREENSHOT } from './spaces/space-list';
import { SPACE_MENU_FILE } from './spaces/space-menu';
import { SPACE_TEMPLATE } from './spaces/template/template';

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
- When you mention another workspace, link it so a tap opens it:
  \`[<its label>](/?workspace=<workspace id>)\`, the id as \`herdr workspace list\`
  gives it (\`w9A\`).
- When a summary, a table, a status board or a chart reads better drawn than
  written, draw it: a fenced block whose language is \`card\` holding an HTML
  fragment (no \`<html>\` or \`<head>\`) is drawn in the chat as a card. Style
  it with \`<style>\` and the variables \`--text\`, \`--muted\`, \`--surface\`,
  \`--border\` and \`--accent\`, so it fits the chat in light and dark. Scripts
  run but it is sandboxed: no storage, and buttons in it do nothing outside
  the card yet. Keep it small enough to read on a phone, and keep a line of
  plain text around it, since a notification shows only the text.
- A message that starts with \`[${IDENTITY.binaryName}]\` comes from ${IDENTITY.productName}, not from the
  person: news about other workspaces, sent while they may be away. Check what
  it names, then report only what they need to know or decide, in a line or
  two. When nothing needs them, say that in one line.
- Leave this workspace's label as it is. ${IDENTITY.productName} finds the main by this folder,
  so a workspace naming convention written for task sessions does not apply here.
`;

let serverUrl: string | null = null;

/** Where this server is reached, for the files that tell the main how to check a space. */
export function setMainServerUrl(url: string): void {
  serverUrl = url;
}

const SPACE_CONTRACT = `- A space lives in \`spaces/<name>/\`. \`<name>\` is its URL: lowercase ASCII
  letters, digits, \`-\` and \`_\`, starting with a letter or digit.
- \`app.ts\` default-exports a Hono app. ${IDENTITY.productName} runs it in its own process
  on the first request, and restarts it when a \`.ts\`, \`.js\`, \`.sql\` or \`.json\`
  file in the folder changes. \`index.html\` is read per request, so it needs no
  restart.
- Data goes in \`c.env.DB\`, which speaks Cloudflare D1's API:
  \`prepare(sql).bind(...).all()\` (\`{ results }\`), \`.first()\`, \`.first("col")\`,
  \`.run()\`, \`.raw()\`, plus \`DB.batch([...])\`. Never write the database file
  directly.
- \`schema.sql\` runs on every start: every statement must be safe to repeat
  (\`CREATE TABLE IF NOT EXISTS\`, \`CREATE INDEX IF NOT EXISTS\`). To change a
  table later, add an \`ALTER TABLE\` only through a guard the app checks itself,
  or a new table.
- The page is served under \`/spaces/<name>/\`, so it uses relative URLs only
  (\`fetch("api/items")\`, never \`"/api/items"\`).
- The page runs sandboxed in its own origin: \`localStorage\`, \`sessionStorage\`
  and cookies are not available. Keep state in the database.
- Packages are imported by name and fetched on first run. Do not add a
  \`package.json\` or run \`bun install\`: a \`node_modules\` folder turns that off.
- \`space.json\` holds the \`title\` and one-line \`description\` shown in the
  person's list of spaces. Write both in the person's language.
- The order of that list and which spaces are off it are kept in
  \`${SPACE_MENU_FILE}\`, which ${IDENTITY.productName} writes. Leave it alone; a space
  taken off the list is still there and still served.
- Design for a phone first, dark and light (\`prefers-color-scheme\`), with
  touch targets at least 44px tall.
- \`${SPACE_SCREENSHOT}\` in the folder is the space's picture: shown beside it
  in the list and under every link to it in the chat. After making a space or
  changing how it looks, save one at phone size (390x844) from a headless
  browser, showing the space in use rather than empty.`;

function checkLine(): string {
  const base = serverUrl ?? 'https://<this server>';
  return `\`curl -s ${base}/spaces/<name>/\` and its API routes. A failed start
  answers 502 with the error.`;
}

function spacesRule(): string {
  return `---
paths:
  - "spaces/**"
---
${MANAGED_NOTE}

# Spaces

${SPACE_CONTRACT}

After a change, check it: ${checkLine()}
`;
}

function newSpaceSkill(): string {
  return `---
name: new-space
description: Make a space - a small saved web app with its own database - when the person asks for a screen, a page, a tracker or an app of their own ("make me a screen for ...", "...を管理する画面を作って").
---
${MANAGED_NOTE}

# new-space

1. Ask only what you cannot reasonably decide. A first version the person can
   try beats a long interview.
2. Pick \`<name>\` and copy \`.claude/skills/new-space/template/\` to
   \`spaces/<name>/\`. The template is a working list with add, check and
   delete; keep what fits and replace the rest.
3. Write \`space.json\`, \`schema.sql\`, \`app.ts\` and \`index.html\` for what was
   asked.
4. Check it: ${checkLine()}
   Then save \`spaces/<name>/${SPACE_SCREENSHOT}\` (see the contract below).
5. Tell the person it is ready, in one or two lines, with a link:
   \`[<title>](/spaces/<name>/)\`. It is also in the spaces list in
   ${IDENTITY.productName}.

## The contract

${SPACE_CONTRACT}
`;
}

const INITIAL_CLAUDE_MD = `# Main

Yours and the main's: ${IDENTITY.productName} writes this file once and never touches it again.
Write here how the main should talk to you and what it should remember.
`;

/** hrdle's files in the main's folder, by path relative to it. */
export function managedFiles(): Array<{ path: string; content: string }> {
  return [
    { path: '.claude/rules/hrdle-main.md', content: MAIN_RULE },
    { path: '.claude/rules/spaces.md', content: spacesRule() },
    { path: '.claude/skills/new-space/SKILL.md', content: newSpaceSkill() },
    ...SPACE_TEMPLATE.map((f) => ({ path: `.claude/skills/new-space/template/${f.name}`, content: f.content })),
  ];
}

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

  for (const file of managedFiles()) {
    const target = join(folder, file.path);
    if ((await readOrNull(target)) === file.content) continue;
    await mkdir(dirname(target), { recursive: true });
    await atomicWriteFile(target, file.content);
    written.push(file.path);
  }
  return written;
}
