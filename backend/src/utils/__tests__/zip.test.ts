import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeZip } from '../../services/local-stt/__tests__/fake-engine';
import { extractZipEntry } from '../zip';

const dir = mkdtempSync(join(tmpdir(), 'zip-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function extract(zip: Buffer, name: string): Promise<string> {
  const path = join(dir, 'a.zip');
  const out = join(dir, 'out');
  writeFileSync(path, zip);
  await extractZipEntry(path, name, out);
  return readFileSync(out, 'utf8');
}

describe('extractZipEntry', () => {
  it('takes one file out, deflated or stored', async () => {
    const files = { 'a.txt': 'first', speech: 'the program '.repeat(20_000) };
    expect(await extract(makeZip(files), 'speech')).toBe(files.speech);
    expect(await extract(makeZip(files, 0), 'speech')).toBe(files.speech);
  });

  it('says what is wrong with anything else', async () => {
    await expect(extract(makeZip({ a: 'x' }), 'speech')).rejects.toThrow('speech is not in the zip');
    await expect(extract(Buffer.from('<html>not found</html>'), 'speech')).rejects.toThrow('not a zip');
  });
});
