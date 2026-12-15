import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readSkills, type SlashCommand } from './slash-commands';

/**
 * Gemini CLI's commands and skills for the chat view's palette.
 *
 * Gemini prints no list of them, so the built-ins are written down here as
 * 0.73.0 has them, and only those the chat can carry through. Left out are the
 * ones that answer in the terminal's own cells and nowhere else (`/stats`,
 * `/about`, `/tools`, `/memory show`), that need the terminal or a browser
 * (`/copy`, `/editor`, `/docs`, `/auth`, `/vim`), that leave it (`/quit`), and
 * `/resume`, which the history view does.
 *
 * The person's own commands are `.toml` files named by their path (`git/fix.toml`
 * is `/git:fix`), and a skill is a command of its name. A project's hides the
 * person's, and `.agents/skills` goes ahead of `.gemini/skills`.
 */
export const GEMINI_BUILTINS: readonly SlashCommand[] = [
  { name: 'model', description: 'Choose the model', kind: 'command', scope: 'user' },
  { name: 'compress', description: 'Replace the conversation with a summary to free up context', kind: 'command', scope: 'user' },
  { name: 'clear', description: 'Clear the screen and start a new conversation', kind: 'command', scope: 'user' },
  { name: 'plan', description: 'Switch to plan mode', kind: 'command', scope: 'user' },
  { name: 'init', description: 'Analyze the project and write a GEMINI.md', kind: 'command', scope: 'user' },
  { name: 'settings', description: 'View and change the settings', kind: 'command', scope: 'user' },
];

const DESCRIPTION_MAX = 200;

async function readCommands(root: string, scope: SlashCommand['scope']): Promise<SlashCommand[]> {
  const files = await readdir(root, { recursive: true }).catch(() => []);
  const commands = await Promise.all(
    files
      .filter((f) => f.endsWith('.toml'))
      .map(async (file): Promise<SlashCommand | undefined> => {
        try {
          const { prompt, description } = Bun.TOML.parse(await readFile(join(root, file), 'utf8')) as Record<string, unknown>;
          if (typeof prompt !== 'string') return undefined;
          const name = file.slice(0, -'.toml'.length).split(/[/\\]/).join(':');
          return {
            name,
            ...(typeof description === 'string' && description ? { description: description.slice(0, DESCRIPTION_MAX) } : {}),
            kind: 'command',
            scope,
          };
        } catch {
          return undefined;
        }
      }),
  );
  return commands.filter((c) => c !== undefined);
}

export async function geminiSlashCommands(cwd: string | null, home = homedir()): Promise<SlashCommand[]> {
  const roots: Array<[string, SlashCommand['scope']]> = [
    ...(cwd && cwd !== home ? [[cwd, 'project'] as [string, SlashCommand['scope']]] : []),
    [home, 'user'],
  ];
  const own = (
    await Promise.all(
      roots.flatMap(([root, scope]) => [
        readCommands(join(root, '.gemini', 'commands'), scope),
        readSkills(join(root, '.agents', 'skills'), scope),
        readSkills(join(root, '.gemini', 'skills'), scope),
      ]),
    )
  ).flat();
  const seen = new Set(GEMINI_BUILTINS.map((c) => c.name));
  return [
    ...GEMINI_BUILTINS,
    ...own
      .filter((c) => !seen.has(c.name) && seen.add(c.name))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
}
