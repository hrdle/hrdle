import type { PaneQuestion } from './shared';

/**
 * What Sakana Code asks before it draws anything, in a directory whose
 * `AGENTS.md` or skills it has not been allowed to read yet:
 *
 * ```
 * Sakana Code may behave in ways you do not intend because of this directory's
 * settings (such as AGENTS.md).
 * Trust the contents of /home/me/app? [y/N]
 * ```
 *
 * Plain terminal output answered by a line of input, measured on 0.2.1. Sakana
 * reports no state to Rex until it is answered, and `no` leaves it. It is the
 * one thing it asks: a tool its permission mode forbids is refused instead.
 */
export interface SakanaTrust {
  question: string;
  detail: string;
}

const TRUST = /^Trust the contents of .+\? \[y\/N\]$/;
/** Rows a long path may be wrapped over. */
const MAX_ROWS = 6;

export function readSakanaTrust(raw: string[]): SakanaTrust | undefined {
  const lines = raw.map((l) => l.trimEnd());
  const end = lines.findLastIndex((l) => l);
  if (!lines[end]?.endsWith(']')) return undefined;
  for (let top = end; top >= 0 && top > end - MAX_ROWS; top--) {
    const text = lines.slice(top, end + 1).join('');
    if (!TRUST.test(text)) continue;
    const above = lines.slice(0, top);
    const warning = above.slice(above.findLastIndex((l) => l.startsWith('Sakana Code may ')));
    return {
      question: text.replace(/ \[y\/N\]$/, ''),
      detail: warning[0]?.startsWith('Sakana Code may ') ? warning.join('') : '',
    };
  }
  return undefined;
}

export const SAKANA_TRUST_ANSWERS = [
  { label: 'Yes', keys: 'y\r' },
  { label: 'No', keys: 'n\r' },
];

/** The same prompt as the glasses take any agent's question. */
export function readSakanaTrustPicker(lines: string[]): PaneQuestion | undefined {
  const trust = readSakanaTrust(lines);
  if (!trust) return undefined;
  return {
    question: trust.question,
    options: SAKANA_TRUST_ANSWERS.map((a) => ({ label: a.label, detail: '' })),
    multiSelect: false,
    choiceKeys: SAKANA_TRUST_ANSWERS.map((a) => a.keys),
  };
}
