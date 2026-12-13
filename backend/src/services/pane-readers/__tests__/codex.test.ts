// Reading Codex's approval prompt.
//
// The fixture is a Codex 0.177.4 TUI, 100x40, asking to run a command outside
// its read-only sandbox, with the paths and the model's wording replaced.
// Row 2 runs to the screen's edge in the middle of a path, and its tail is on
// the next row.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCodexApproval, readCodexApprovalPicker } from '../codex';

const fixture = (path: string) => readFileSync(join(import.meta.dir, path), 'utf8').split('\n');
const APPROVAL = fixture('fixtures/codex-approval.txt');
const panel = (name: string) => fixture(`../../__tests__/fixtures/codex-panel/${name}.txt`);

describe('Codex approval prompt', () => {
  test('the question, what it would run, and each row with its key', () => {
    expect(readCodexApproval(APPROVAL)).toEqual({
      question: 'Would you like to run the following command?',
      detail: [
        'Environment: local',
        'Reason: Allow running the touch command once?',
        '$ touch /tmp/build-cache/s/123456789012/workspaces/demo/hello.txt',
      ],
      options: [
        { label: 'Yes, proceed', key: 'y' },
        {
          label: "Yes, and don't ask again for commands that start with `touch /tmp/build-cache/s/123456789012/workspaces/demo/hello.txt`",
          key: 'p',
        },
        { label: 'No, and tell Codex what to do differently', key: '\x1b' },
      ],
      cursor: 0,
    });
  });

  test('the pickers drawn in the same place are not approval prompts', () => {
    for (const name of ['model', 'permissions', 'review', 'status', 'rename', 'idle', 'diff']) {
      expect(readCodexApproval(panel(name))).toBeUndefined();
    }
  });

  test('a row without its key is not this prompt', () => {
    const edited = APPROVAL.map((l) => l.replace('Yes, proceed (y)', 'Yes, proceed'));
    expect(readCodexApproval(edited)).toBeUndefined();
  });

  test('the glasses get the keys and the row that takes words', () => {
    const picker = readCodexApprovalPicker(APPROVAL);
    expect(picker?.choiceKeys).toEqual(['y', 'p', '\x1b']);
    expect(picker?.options.map((o) => !!o.freeText)).toEqual([false, false, true]);
  });
});
