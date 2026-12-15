import { homedir } from 'node:os';
import { join } from 'node:path';
import { readSkills, type SlashCommand } from './slash-commands';

/**
 * Sakana Code's commands and skills for the chat view's palette.
 *
 * Sakana prints no list of them, so the built-ins are written down here as
 * 0.2.1's own `/` popup shows them, and only those the chat can carry through.
 * Left out are the ones that need the terminal or leave it: `/copy`, `/edit`,
 * `/login`, `/logout`, `/exit`, `/help`, and `/resume`, whose list is narrowed
 * by typing (the history view does that job).
 *
 * Skills are read where Sakana reads them: the person's `~/.agents/skills`, and
 * `.agents/skills` and `.sakana/skills` in the directory it was started in,
 * without looking further up.
 */
export const SAKANA_BUILTINS: readonly SlashCommand[] = [
  { name: 'model', description: 'Switch the model and reasoning effort', kind: 'command', scope: 'user' },
  { name: 'effort', description: 'Switch the reasoning effort', kind: 'command', scope: 'user' },
  { name: 'status', description: 'Show the session, model, workspace, and permissions', kind: 'command', scope: 'user' },
  { name: 'usage', description: 'Show plan usage and when the limits reset', kind: 'command', scope: 'user' },
  { name: 'compact', description: 'Compact the conversation to free up context', kind: 'command', scope: 'user' },
  { name: 'clear', description: 'Clear the screen and start a new chat', kind: 'command', scope: 'user' },
  { name: 'fork', description: 'Continue in a copy of this session', kind: 'command', scope: 'user' },
  { name: 'rename', description: 'Name this session', kind: 'command', scope: 'user' },
];

export async function sakanaSlashCommands(cwd: string | null, home = homedir()): Promise<SlashCommand[]> {
  const project = cwd && cwd !== home ? [join(cwd, '.sakana', 'skills'), join(cwd, '.agents', 'skills')] : [];
  const skills = (
    await Promise.all([
      ...project.map((dir) => readSkills(dir, 'project')),
      readSkills(join(home, '.agents', 'skills'), 'user'),
    ])
  ).flat();
  const seen = new Set(SAKANA_BUILTINS.map((c) => c.name));
  return [
    ...SAKANA_BUILTINS,
    ...skills
      .filter((s) => !seen.has(s.name) && seen.add(s.name))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
}
