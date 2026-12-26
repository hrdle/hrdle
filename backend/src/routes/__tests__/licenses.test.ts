import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { licenses } from '../licenses';

test('the page carries the whole notice of each embedded work, as text', async () => {
  const res = await licenses.request('/');
  expect(res.headers.get('content-type')).toStartWith('text/plain');
  const page = await res.text();
  for (const notice of ['keyboard/mozc-words.NOTICE.md', 'keyboard/mozc/NOTICE.md', 'terminal-mirror/NOTICE.md']) {
    expect(page).toContain(readFileSync(join(import.meta.dir, '../../services', notice), 'utf8'));
  }
});
