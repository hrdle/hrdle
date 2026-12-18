import { describe, expect, it } from 'bun:test';
import { loadVt } from '../vt';

const enc = (s: string) => new TextEncoder().encode(s);
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping escape sequences
const plain = (s: string) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

describe('VtTerminal', () => {
  it('reports the screen, cursor and history it was written', async () => {
    const vt = await loadVt();
    const t = vt.create(20, 4, 1 << 20);
    for (let i = 1; i <= 10; i++) t.write(enc(`line ${i}\r\n`));
    t.write(enc('\x1b[31mred\x1b[0m'));
    const s = t.screen();
    expect(s.rows).toBe(4);
    expect(s.cols).toBe(20);
    expect(s.historyRows).toBe(7);
    const lines = s.text.split('\n');
    expect(lines.length).toBe(4);
    expect(lines.map((l) => plain(l).trimEnd())).toEqual(['line 8', 'line 9', 'line 10', 'red']);
    expect(lines[3]).toContain('\x1b[');
    expect(s.cursor).toEqual({ x: 3, y: 3, visible: true });
    t.free();
  });

  it('keeps empty rows at the foot of the screen', async () => {
    const vt = await loadVt();
    const t = vt.create(20, 5, 1 << 20);
    t.write(enc('top\r\n'));
    const lines = t.screen().text.split('\n');
    expect(lines.length).toBe(5);
    expect(plain(lines[0]).trimEnd()).toBe('top');
    t.free();
  });

  it('returns history then screen from recent()', async () => {
    const vt = await loadVt();
    const t = vt.create(20, 3, 1 << 20);
    for (let i = 1; i <= 6; i++) t.write(enc(`r${i}\r\n`));
    const lines = t.recent().split('\n').map((l) => plain(l).trimEnd());
    expect(lines).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', '']);
    t.free();
  });

  it('tracks the alternate screen, cursor visibility and bracketed paste', async () => {
    const vt = await loadVt();
    const t = vt.create(20, 3, 1 << 20);
    t.write(enc('\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[2;5H'));
    const s = t.screen();
    expect(s.altScreen).toBe(true);
    expect(s.bracketedPaste).toBe(true);
    expect(s.cursor).toEqual({ x: 4, y: 1, visible: false });
    t.write(enc('\x1b[?1049l\x1b[?25h'));
    expect(t.screen().altScreen).toBe(false);
    t.free();
  });

  it('wraps wide characters by their width', async () => {
    const vt = await loadVt();
    const t = vt.create(6, 2, 1 << 20);
    t.write(enc('日本語漢字'));
    const lines = t.screen().text.split('\n').map((l) => plain(l).trimEnd());
    expect(lines).toEqual(['日本語', '漢字']);
    t.free();
  });

  it('resizes', async () => {
    const vt = await loadVt();
    const t = vt.create(20, 3, 1 << 20);
    t.resize(30, 6);
    expect(t.screen().cols).toBe(30);
    expect(t.screen().rows).toBe(6);
    t.free();
  });
});
