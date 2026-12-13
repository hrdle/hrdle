import { describe, expect, test } from 'bun:test';
import { CODEX_BUILTINS, skillsFromList } from '../codex-commands';

describe('Codex palette', () => {
  test('built-ins are typed with a slash, and none needs a screen the chat cannot drive', () => {
    const names = CODEX_BUILTINS.map((c) => c.name);
    for (const ok of ['new', 'compact', 'model', 'permissions', 'review', 'status']) expect(names).toContain(ok);
    for (const screen of ['diff', 'experimental', 'resume', 'exit', 'recap']) {
      expect(names).not.toContain(screen);
    }
    expect(CODEX_BUILTINS.every((c) => c.sigil === undefined && c.kind === 'command')).toBe(true);
  });

  // The shape `codex app-server` answers `skills/list` with (0.177.4).
  test('enabled skills, mentioned with $, each name once', () => {
    const skills = skillsFromList({
      data: [
        {
          skills: [
            { name: 'rex', description: 'Use the rex CLI', enabled: true },
            { name: 'imagegen', description: 'Generate images', interface: { shortDescription: 'Image Gen' }, enabled: true },
            { name: 'off', description: 'Disabled', enabled: false },
            { name: 'rex', description: 'A system skill of the same name', enabled: true },
            { name: '', description: 'nameless', enabled: true },
          ],
        },
      ],
    });
    expect(skills).toEqual([
      { name: 'rex', description: 'Use the rex CLI', kind: 'skill', scope: 'user', sigil: '$' },
      { name: 'imagegen', description: 'Image Gen', kind: 'skill', scope: 'user', sigil: '$' },
    ]);
  });

  test('nothing usable is no skills', () => {
    expect(skillsFromList({})).toEqual([]);
    expect(skillsFromList({ data: [{}] })).toEqual([]);
  });
});
