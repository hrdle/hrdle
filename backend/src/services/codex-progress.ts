import type { ClaudeProgress } from './claude-progress';
import { INPUT_RULE } from './claude-footer';

/**
 * The line Codex draws above its input box while a turn runs:
 *
 * ```
 * • Working (9s • esc to interrupt) · 1 background terminal running · /ps to view · /stop to close
 * ──────────────────────────────────            <- top rule of the input box
 * › Ask Codex to do anything
 * ──────────────────────────────────            <- bottom rule
 *   GPT-6.2-Astra medium · ~/repos/hrdle
 * ```
 *
 * Measured on Codex 0.177.4. The elapsed time and the background terminals are
 * published nowhere else: the rollout is written an item at a time, so a long
 * command looks from there like a turn that has stalled. What marks the line
 * as the running turn is `esc to interrupt` closing the parentheses; a finished
 * turn leaves `Worked for 6s` in the history instead, with no such hint.
 */

const SPINNER = /^(\S)\s+(.+?)\s+\(([^()]*?)\s*•\s*esc to interrupt\)(.*)$/;
/** Queued messages and hints sit between the line and the box. */
const MAX_GAP_LINES = 8;

export function parseCodexProgress(screen: string): ClaudeProgress | null {
  const lines = screen.split('\n').map((l) => l.replace(/\r$/, '').replace(/\s+$/, ''));
  let bottom = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (INPUT_RULE.test(lines[i]!)) {
      bottom = i;
      break;
    }
  }
  let top = -1;
  for (let i = bottom - 1; i >= 0; i--) {
    if (INPUT_RULE.test(lines[i]!)) {
      top = i;
      break;
    }
  }
  if (top < 0) return null;

  for (let i = top - 1; i >= 0 && top - i <= MAX_GAP_LINES; i--) {
    const m = SPINNER.exec(lines[i]!);
    if (!m) continue;
    const extra = m[4]!
      .split('·')
      .map((p) => p.trim())
      // `/ps to view`, `/stop to close`: what to type, not how far it got.
      .filter((p) => p && !p.startsWith('/'));
    const detail = [m[3]!.trim(), ...extra].filter(Boolean).join(' · ');
    return { glyph: m[1]!, label: m[2]!, ...(detail ? { detail } : {}) };
  }
  return null;
}
