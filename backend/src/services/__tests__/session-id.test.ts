import { describe, expect, test } from 'bun:test';
import type { HerdrWorkspace } from '../herdr-client';
import { resolveByLabel, workspacesLabelled } from '../herdr';

/**
 * A session's address used to be its workspace label - text a person edits,
 * and which the workspace-naming convention has every agent rewrite twice per
 * task. Renaming one sent the next message nowhere, and two workspaces sharing
 * a name sent it somewhere wrong with a 200.
 */

const ws = (workspace_id: string, label?: string): HerdrWorkspace =>
  ({ workspace_id, label }) as HerdrWorkspace;

describe('resolveByLabel', () => {
  test('resolves a name only one workspace carries', () => {
    const list = [ws('w1', 'life'), ws('w2', 'release work — 作業中')];
    expect(resolveByLabel(list, 'life')?.workspace_id).toBe('w1');
  });

  test('refuses an ambiguous name rather than taking the first', () => {
    // The failure this exists for: the caller is told which session it reached
    // by being told nothing reached one, instead of a 200 naming no workspace.
    const list = [ws('w1', '汎用'), ws('w2', '汎用')];
    expect(resolveByLabel(list, '汎用')).toBeNull();
  });

  test('is null for a name nothing carries', () => {
    expect(resolveByLabel([ws('w1', 'life')], 'gone')).toBeNull();
  });

  test('ignores surrounding whitespace on the stored label', () => {
    expect(resolveByLabel([ws('w1', ' life ')], 'life')?.workspace_id).toBe('w1');
  });
});

describe('workspacesLabelled', () => {
  test('returns every workspace with the name, which is what "is it taken" needs', () => {
    const list = [ws('w1', '汎用'), ws('w2', '汎用'), ws('w3', 'life')];
    expect(workspacesLabelled(list, '汎用').map((w) => w.workspace_id)).toEqual(['w1', 'w2']);
  });
});
