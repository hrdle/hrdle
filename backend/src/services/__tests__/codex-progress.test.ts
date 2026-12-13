// The fixtures are a Codex 0.177.4 TUI, 100 columns wide, captured while a turn
// ran a command in the background and after it ended (its `└ Tip` line sits
// above the box). The model's own words are replaced.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCodexProgress } from '../codex-progress';

const fixture = (name: string) => readFileSync(join(import.meta.dir, 'fixtures/codex-progress', `${name}.txt`), 'utf8');

describe('Codex progress line', () => {
  test('the elapsed time and the background work, without the key hints', () => {
    expect(parseCodexProgress(fixture('working'))).toEqual({
      glyph: '•',
      label: 'Working',
      detail: '8s · 1 background terminal running',
    });
  });

  test('a turn that has ended has none', () => {
    expect(parseCodexProgress(fixture('idle'))).toBeNull();
  });

  test('a minute and over', () => {
    const screen = fixture('working').replace('(8s • esc', '(1m 05s • esc').replace(/ · 1 background.*$/m, '');
    expect(parseCodexProgress(screen)).toEqual({ glyph: '•', label: 'Working', detail: '1m 05s' });
  });

  test('the same words in the history above are not the line', () => {
    const screen = fixture('idle').replace('• ok', '• Working (8s • esc to interrupt)\n\n\n\n\n\n\n\n\n• ok');
    expect(parseCodexProgress(screen)).toBeNull();
  });

  test('a screen with no input box has none', () => {
    expect(parseCodexProgress('• Working (3s • esc to interrupt)')).toBeNull();
  });
});
