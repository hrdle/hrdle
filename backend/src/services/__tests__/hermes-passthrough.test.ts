import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../../shared/identity';
import {
  applyHermesPaneEnv,
  hermesPaneEnvConfigured,
  hermesProfiles,
  mergePassthrough,
  PANE_ENV_NAMES,
  readPassthrough,
  rollbackHermesPaneEnv,
  rollbackPassthrough,
} from '../hermes-passthrough';

describe('passthrough list edits', () => {
  test('merge adds only what is missing, after what is there', () => {
    expect(mergePassthrough(['GEM_HOME', 'HERDR_TAB_ID'], PANE_ENV_NAMES)).toEqual({
      next: ['GEM_HOME', 'HERDR_TAB_ID', 'HERDR_PANE_ID', 'HERDR_WORKSPACE_ID'],
      added: ['HERDR_PANE_ID', 'HERDR_WORKSPACE_ID'],
    });
    expect(mergePassthrough(PANE_ENV_NAMES, PANE_ENV_NAMES).added).toEqual([]);
  });

  test('rollback removes what was added and keeps the rest', () => {
    expect(rollbackPassthrough(['GEM_HOME', 'HERDR_PANE_ID', 'HERDR_TAB_ID'], ['HERDR_PANE_ID', 'HERDR_WORKSPACE_ID']))
      .toEqual(['GEM_HOME', 'HERDR_TAB_ID']);
  });

  test('the list is read in both forms Hermes writes it', () => {
    expect(readPassthrough('terminal:\n  client_env_passthrough: []  # e.g.\n')).toEqual([]);
    expect(readPassthrough('terminal:\n  client_env_passthrough:     # e.g.\n    - HERDR_PANE_ID\n')).toEqual(['HERDR_PANE_ID']);
    expect(readPassthrough('terminal: {}\n')).toEqual([]);
    expect(readPassthrough('terminal:\n  client_env_passthrough: 3\n')).toBeUndefined();
  });
});

// A stand-in `hermes` that answers the three commands the writer uses the way
// Hermes 0.23 does, writing the list into the profile's config.yaml (JSON is
// valid flow YAML). The `broken` profile fails to write; the `corrupt` one
// writes a file that no longer parses, as the real one does on `set []`.
const FAKE_HERMES = `#!/bin/sh
profile="$2"
if [ "$profile" = default ]; then cfg="$HERMES_HOME/config.yaml"; else cfg="$HERMES_HOME/profiles/$profile/config.yaml"; fi
store="$FAKE_STORE/$profile.json"
[ -f "$store" ] || echo '[]' > "$store"
case "$4" in
  get) cat "$store" ;;
  set|unset)
    [ "$profile" = broken ] && { echo "boom" >&2; exit 1; }
    [ "$profile" = corrupt ] && { printf 'terminal:\\n  client_env_passthrough:\\n[]\\nx: y: z\\n' > "$cfg"; exit 0; }
    if [ "$4" = unset ]; then v='[]'; else v="$6"; fi
    printf '%s' "$v" > "$store"
    printf 'terminal:\\n  client_env_passthrough: %s\\n' "$v" > "$cfg" ;;
esac
`;

describe('applying and rolling back through hermes', () => {
  let dir: string;
  let bin: string;
  const saved = { home: process.env.HERMES_HOME, data: process.env[IDENTITY.dataDirEnv], store: process.env.FAKE_STORE };
  const list = (profile: string) => JSON.parse(readFileSync(join(dir, 'store', `${profile}.json`), 'utf8'));

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'hermes-pt-'));
    mkdirSync(join(dir, 'home', 'profiles', 'work'), { recursive: true });
    mkdirSync(join(dir, 'store'));
    writeFileSync(join(dir, 'home', 'config.yaml'), 'terminal: {}\n');
    writeFileSync(join(dir, 'home', 'profiles', 'work', 'config.yaml'), 'terminal: {}\n');
    writeFileSync(join(dir, 'store', 'work.json'), '["GEM_HOME","HERDR_TAB_ID"]');
    bin = join(dir, 'hermes');
    writeFileSync(bin, FAKE_HERMES);
    chmodSync(bin, 0o755);
    process.env.HERMES_HOME = join(dir, 'home');
    process.env[IDENTITY.dataDirEnv] = join(dir, 'data');
    process.env.FAKE_STORE = join(dir, 'store');
  });
  afterAll(() => {
    for (const [key, value] of [['HERMES_HOME', saved.home], [IDENTITY.dataDirEnv, saved.data], ['FAKE_STORE', saved.store]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  test('every profile is found', () => {
    expect(hermesProfiles().map((p) => p.name)).toEqual(['default', 'work']);
  });

  test('apply adds the names to each profile, records only its own, and is idempotent', async () => {
    expect(await applyHermesPaneEnv(bin)).toEqual({ configured: ['default', 'work'], failed: [] });
    expect(list('default')).toEqual(PANE_ENV_NAMES);
    expect(list('work')).toEqual(['GEM_HOME', 'HERDR_TAB_ID', 'HERDR_PANE_ID', 'HERDR_WORKSPACE_ID']);
    const ledger = JSON.parse(readFileSync(join(dir, 'data', 'hermes-pane-env.json'), 'utf8'));
    expect(ledger.profiles.work.added).toEqual(['HERDR_PANE_ID', 'HERDR_WORKSPACE_ID']);
    await applyHermesPaneEnv(bin);
    expect(list('work')).toEqual(['GEM_HOME', 'HERDR_TAB_ID', 'HERDR_PANE_ID', 'HERDR_WORKSPACE_ID']);
  });

  test('rollback takes out only what apply added, then the ledger', async () => {
    expect(await rollbackHermesPaneEnv(bin)).toEqual({ configured: ['default', 'work'], failed: [] });
    // Emptied with `unset`, which Hermes writes safely, not `set []`.
    expect(list('default')).toEqual([]);
    expect(readFileSync(join(dir, 'home', 'config.yaml'), 'utf8')).toContain('client_env_passthrough: []');
    expect(list('work')).toEqual(['GEM_HOME', 'HERDR_TAB_ID']);
    expect(existsSync(join(dir, 'data', 'hermes-pane-env.json'))).toBe(false);
  });

  test('a profile that cannot be written is reported, the others are done', async () => {
    mkdirSync(join(dir, 'home', 'profiles', 'broken'));
    writeFileSync(join(dir, 'home', 'profiles', 'broken', 'config.yaml'), 'terminal: {}\n');
    const result = await applyHermesPaneEnv(bin);
    expect(result.configured).toEqual(['default', 'work']);
    expect(result.failed).toEqual([{ profile: 'broken', error: 'boom; config.yaml was restored' }]);
    rmSync(join(dir, 'home', 'profiles', 'broken'), { recursive: true });
  });

  test('a write that leaves config.yaml unreadable is undone byte for byte', async () => {
    const cfg = join(dir, 'home', 'profiles', 'corrupt', 'config.yaml');
    mkdirSync(join(dir, 'home', 'profiles', 'corrupt'));
    const original = '# kept\nterminal: {}\nother: 1\n';
    writeFileSync(cfg, original);
    const result = await applyHermesPaneEnv(bin);
    expect(result.failed).toEqual([
      { profile: 'corrupt', error: 'hermes left config.yaml unreadable or wrong; config.yaml was restored' },
    ]);
    expect(readFileSync(cfg, 'utf8')).toBe(original);
  });

  test('configured means every profile file lists every name', () => {
    const profile = { name: 'x', configPath: join(dir, 'x.yaml') };
    writeFileSync(profile.configPath, 'terminal:\n  client_env_passthrough: [HERDR_PANE_ID]\n');
    expect(hermesPaneEnvConfigured([profile])).toBe(false);
    writeFileSync(profile.configPath, `terminal:\n  client_env_passthrough: ${JSON.stringify(PANE_ENV_NAMES)}\n`);
    expect(hermesPaneEnvConfigured([profile])).toBe(true);
    expect(hermesPaneEnvConfigured([])).toBe(true);
  });
});
