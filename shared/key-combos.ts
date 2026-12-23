import { z } from 'zod';
import { AGENT_PROVIDER_IDS, PLAIN_SHELL } from './types';

/**
 * A key pressed with Ctrl or Shift on the own keyboard, by name: `C-c`,
 * `S-Tab`, `C-S-Left`. Only what a modifier was held for; text never is one.
 */
export const KeyComboUseSchema = z.object({
  combo: z.string().regex(/^(?:C-(?:[a-z0-9@[\]\\^_/?-]|Space)|(?:C-|S-|C-S-)(?:Tab|Left|Right|Up|Down))$/),
  /** What the pane was running. */
  program: z.enum([...AGENT_PROVIDER_IDS, PLAIN_SHELL]),
});

export type KeyComboUse = z.infer<typeof KeyComboUseSchema>;

export interface KeyComboCount extends KeyComboUse {
  count: number;
  /** The day it was last used, `YYYY-MM-DD` in UTC. */
  last: string;
}
