import { describe, expect, test } from 'bun:test';
import { paletteFromDump } from '../hermes-commands';

// The shapes Hermes 0.23 prints: completion items, alias -> canonical names,
// and per-command `desktop` (null when a composer may offer it).
describe('Hermes palette', () => {
  test('canonical commands a composer can run, then skills', () => {
    const palette = paletteFromDump({
      items: [
        { text: 'new', meta: 'Start a new session', kind: 'command' },
        { text: 'reset', meta: 'alias for /new', kind: 'command' },
        { text: 'clear', meta: 'Clear screen', kind: 'command' },
        { text: '/density', meta: 'TUI control', kind: 'command' },
        { text: 'model', meta: '', kind: 'command' },
        { text: 'herdr', meta: 'Control herdr', kind: 'skill' },
        { text: 'new', meta: 'duplicate', kind: 'command' },
      ],
      canon: { '/new': '/new', '/reset': '/new', '/clear': '/clear', '/model': '/model' },
      commands: { '/new': { desktop: null }, '/clear': { desktop: 'terminal' }, '/model': { desktop: null } },
    });
    expect(palette).toEqual([
      { name: 'new', description: 'Start a new session', kind: 'command', scope: 'user' },
      { name: 'model', description: undefined, kind: 'command', scope: 'user' },
      { name: 'herdr', description: 'Control herdr', kind: 'skill', scope: 'user' },
    ]);
  });

  test('nothing usable is an empty palette', () => {
    expect(paletteFromDump({})).toEqual([]);
  });
});
