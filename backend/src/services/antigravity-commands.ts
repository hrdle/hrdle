import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { readSkills, type SlashCommand } from './slash-commands';

/**
 * Antigravity CLI's commands and skills for the chat view's palette.
 *
 * Antigravity prints no list of them, so the built-ins are written down here as
 * 1.5.31's own `/` popup shows them, and only those the chat can carry through.
 * Left out are the ones that need the terminal or leave it (`/copy`, `/diff`,
 * `/open`, `/keybindings`, `/login`, `/exit`), that only change how it looks,
 * and `/btw`, whose answer is drawn on the screen alone. `/resume` is the
 * history view's job.
 */
export const ANTIGRAVITY_BUILTINS: readonly SlashCommand[] = (
  [
    ['model', 'Switch the model'],
    ['effort', "Set the model's reasoning effort"],
    ['usage', 'Show model quota usage'],
    ['credits', 'Show the AI credits that are left'],
    ['context', 'Show what fills the context'],
    ['compact', 'Compact the conversation to free up context'],
    ['clear', 'Clear the conversation and start a new one'],
    ['fork', 'Continue in a copy of this conversation'],
    ['rewind', 'Go back to an earlier message'],
    ['rename', 'Name this conversation'],
    ['plan', 'Plan before carrying a task out'],
    ['goal', 'Run until the goal is reached'],
    ['grill-me', 'Be asked about a task before it starts'],
    ['artifact', 'Review the artifacts'],
    ['tasks', 'Show the background tasks'],
    ['agents', 'Show the agents and subagents'],
    ['skills', 'Show the loaded skills'],
    ['mcp', 'Show the MCP servers'],
    ['permissions', 'Change the tool permissions'],
    ['config', 'Change the settings'],
    ['add-dir', 'Add a directory to the workspace'],
    ['schedule', 'Run an instruction later or repeatedly'],
    ['browser', 'Give a web task to the browser agent'],
    ['learn', 'Turn corrections into rules or skills'],
  ] as const
).map(([name, description]) => ({ name, description, kind: 'command', scope: 'user' }));

/** The directory itself and those above it, up to the root of its repository. */
function projectDirs(cwd: string, home: string): string[] {
  const dirs: string[] = [];
  for (let dir = cwd; dir !== home; dir = dirname(dir)) {
    dirs.push(dir);
    if (existsSync(join(dir, '.git'))) return dirs;
    if (dirname(dir) === dir) break;
  }
  return dirs.slice(0, 1);
}

/** Skills are read where Antigravity reads them; of two with one name the first here wins, as it does there. */
export async function antigravitySlashCommands(cwd: string | null, home = homedir()): Promise<SlashCommand[]> {
  const project = cwd ? projectDirs(cwd, home).map((dir) => join(dir, '.agents', 'skills')) : [];
  const user = [
    join(home, '.gemini', 'config', 'skills'),
    join(home, '.agents', 'skills'),
    join(home, '.gemini', 'antigravity-cli', 'skills'),
    join(home, '.gemini', 'skills'),
  ];
  const skills = (
    await Promise.all([
      ...project.map((dir) => readSkills(dir, 'project')),
      ...user.map((dir) => readSkills(dir, 'user')),
    ])
  ).flat();
  const seen = new Set(ANTIGRAVITY_BUILTINS.map((c) => c.name));
  return [
    ...ANTIGRAVITY_BUILTINS,
    ...skills
      .filter((s) => !seen.has(s.name) && seen.add(s.name))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
}
