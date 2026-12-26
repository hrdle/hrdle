/**
 * What a pane is asking, read the way that pane's agent draws it.
 *
 * There used to be one reader for all of them: find lines that begin with a
 * number, take the longest run, call it a menu. It could not tell a question
 * from a listing because nothing about a numbered line says which it is - and
 * on 2026-08-12 a wearer was offered `71` / `const INFO_TTL_MS = 5 * 60_000;`
 * off a `grep`, and four options out of a sentence Claude had written in prose.
 *
 * The agent running in the pane is known (`BlockInfo.agent`), and each one draws
 * its question inside furniture of its own. So the reading is dispatched on it,
 * and **an agent with no reader gets no options** rather than the general rule.
 * That default is the point of the change: a guess offered to someone wearing
 * the glasses costs more than a question shown without its options, because the
 * guess is answered and the omission is only read.
 *
 * The blast radius is per agent too. A TUI that changes breaks its own reader
 * and no one else's, which was not true of the shape-matching one - Claude's
 * preview panel arriving broke the reading of every agent's options at once.
 */

import type { AgentProvider } from '../../../../shared/types';
import { readClaudePicker } from './claude';
import { readOpenCodePicker } from './opencode';
import { readPiSelect } from './pi';
import type { PaneQuestion, PaneRead } from './shared';
import { readGrokPicker } from './grok';
import { readHermesClarify } from './hermes';
import { readCodexApprovalPicker } from './codex';
import { readSakanaTrustPicker } from './sakana';
import { readAntigravityPicker } from './antigravity';

export type { PaneQuestion, PaneRead, PickerOption } from './shared';

/**
 * The agents whose picker this side can read off the screen.
 *
 * Deliberately short. Adding one means writing a reader against a captured pane
 * and a test that holds that capture - not relaxing a pattern until it matches.
 *
 * The agents missing from it are not unsupported: `opencode` draws its options
 * side by side in colour, which `glasses-relay.ts` reads separately because it
 * needs the escape sequences this path has already had stripped. What they do
 * not get is a guess made from the shape of their output.
 *
 * hermes has a reader and no record: its clarify panel is drawn by its own CLI
 * and the open question reaches no transcript until it is answered, so the
 * screen is the only source.
 */
const READERS: Partial<Record<AgentProvider, (read: PaneRead) => PaneQuestion | undefined>> = {
  claude: (r) => readClaudePicker(r.lines),
  grok: (r) => readGrokPicker(r.lines),
  opencode: readOpenCodePicker,
  pi: (r) => readPiSelect(r.lines),
  hermes: (r) => readHermesClarify(r.lines),
  codex: (r) => readCodexApprovalPicker(r.lines),
  sakana: (r) => readSakanaTrustPicker(r.lines),
  antigravity: (r) => readAntigravityPicker(r.lines),
};

/**
 * The agents whose prompt cannot be read from the text alone.
 *
 * OpenCode marks the row its cursor is on by painting it, and nothing else:
 * every row is `N. [x] label` at the same indent, so stripped of its colours
 * the list says which options there are and not which one is under the cursor.
 * The paint costs a second read of the pane, so it is fetched for the agents
 * that need it and no others.
 */
const NEEDS_PAINT = new Set<AgentProvider>(['opencode']);

export function readerNeedsPaint(agent: AgentProvider | undefined): boolean {
  return !!agent && NEEDS_PAINT.has(agent);
}

export function readPaneQuestion(agent: AgentProvider | undefined, read: PaneRead): PaneQuestion | undefined {
  if (!agent) return undefined;
  return READERS[agent]?.(read);
}

/** Whether this side has a reader for the agent at all — the caller needs to
 *  tell "read it, and it is asking nothing" from "cannot read this one", and
 *  they are different answers. */
export function hasPaneReader(agent: AgentProvider | undefined): boolean {
  return !!agent && agent in READERS;
}
