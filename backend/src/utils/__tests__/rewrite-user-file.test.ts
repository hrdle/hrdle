import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rewriteUserFile } from '../storage';

const dirs: string[] = [];
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'rewrite-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('rewriteUserFile', () => {
  test('keeps a 0600 file at 0600', async () => {
    const f = join(scratch(), 'config.toml');
    writeFileSync(f, 'a');
    chmodSync(f, 0o600);
    await rewriteUserFile(f, 'b');
    expect(readFileSync(f, 'utf8')).toBe('b');
    expect(statSync(f).mode & 0o777).toBe(0o600);
  });

  test('writes through a symlink and leaves the link in place', async () => {
    const d = scratch();
    const real = join(d, 'real.json');
    const link = join(d, 'settings.json');
    writeFileSync(real, '{}');
    symlinkSync(real, link);
    await rewriteUserFile(link, '{"x":1}');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, 'utf8')).toBe('{"x":1}');
  });

  test('creates a file that is not there', async () => {
    const f = join(scratch(), 'new.json');
    await rewriteUserFile(f, 'n');
    expect(readFileSync(f, 'utf8')).toBe('n');
  });
});
