import { expect, test } from 'bun:test';
import { keyboard } from '../keyboard';

test('the converter is named by its bytes and handed over still gzipped', async () => {
  const { rev } = (await (await keyboard.request('/mozc')).json()) as { rev: string };
  expect(rev).toMatch(/^[0-9a-f]+$/);
  for (const name of ['mozc_web.js', 'mozc_web.wasm', 'mozc.data']) {
    const res = await keyboard.request(`/mozc/${name}`);
    // Said to be encoded, a browser would unpack it before the page does.
    expect(res.headers.get('content-encoding')).toBeNull();
    expect([...new Uint8Array(await res.arrayBuffer()).slice(0, 2)]).toEqual([0x1f, 0x8b]);
  }
});

test('nothing else is served from there', async () => {
  for (const name of ['NOTICE.md', 'toString', '..%2Fmodel.ts']) {
    expect((await keyboard.request(`/mozc/${name}`)).status).toBe(404);
  }
});
