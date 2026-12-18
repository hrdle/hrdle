import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CellGrid } from '../src/grid';
import { allocCells, LibGhosttyVt, ScreenEncoder, type VtTerminal } from '../src/server';

const vt = await LibGhosttyVt.load(readFileSync(path.join(import.meta.dir, '../wasm/ghostty-vt.wasm')));
const make = (o: { cols: number; rows: number }) => vt.create(o);
const REC_DIR = path.join(import.meta.dir, '../../bench/rec');

function* chunks(file: string): Generator<Uint8Array> {
  const d = readFileSync(file);
  let i = 0;
  while (i < d.length) {
    const len = d.readUInt32LE(i + 8);
    yield d.subarray(i + 12, i + 12 + len);
    i += 12 + len;
  }
}

/** Every cell the client holds must equal the emulator's, style included. */
function assertSame(src: VtTerminal, grid: CellGrid): void {
  src.sync();
  const cells = allocCells(src.cols * src.rows);
  src.readCells(cells);
  expect(grid.cols).toBe(src.cols);
  expect(grid.rows).toBe(src.rows);
  for (let i = 0; i < cells.cp.length; i++) {
    const s = grid.styles[grid.st[i]];
    if (grid.cp[i] !== cells.cp[i] || s.fg !== cells.fg[i] || s.bg !== cells.bg[i] || s.attrs !== cells.attrs[i]) {
      throw new Error(`cell ${i} (${i % src.cols},${Math.floor(i / src.cols)}) differs: grid cp=${grid.cp[i]} src cp=${cells.cp[i]}`);
    }
  }
  // The client's text must equal what libghostty's own formatter says is on
  // screen, which checks the cell decoding against the library itself.
  const reference = src.format('plain').split('\n').map((l) => l.replace(/\s+$/, ''));
  const mine = grid.text().split('\n');
  while (mine.length && mine[mine.length - 1] === '') mine.pop();
  while (reference.length && reference[reference.length - 1] === '') reference.pop();
  expect(mine).toEqual(reference.slice(Math.max(0, reference.length - mine.length)));
  const c = src.cursor();
  expect([grid.cursor.x, grid.cursor.y, grid.cursor.visible]).toEqual([c.x, c.y, c.visible]);
}

describe('encoder to grid', () => {
  test('text, wide characters and clusters', () => {
    const src = make({ cols: 40, rows: 6 });
    const enc = new ScreenEncoder(src);
    const grid = new CellGrid();
    src.write('hello 日本語 🎉 👨‍👩‍👧 🇯🇵\r\n\x1b[31;1mred bold\x1b[0m \x1b[7minverse\x1b[0m');
    grid.apply(enc.encode() as Uint8Array);
    assertSame(src, grid);
    expect(grid.rowText(0)).toBe('hello 日本語 🎉 👨‍👩‍👧 🇯🇵');
    expect(enc.encode()).toBeNull();
  });

  test('a scroll is sent as a scroll plus the new rows', () => {
    const src = make({ cols: 20, rows: 10 });
    const enc = new ScreenEncoder(src);
    const grid = new CellGrid();
    for (let i = 0; i < 10; i++) src.write(`line ${i}\r\n`);
    grid.apply(enc.encode() as Uint8Array);
    src.write('line 10\r\nline 11\r\n');
    const frame = enc.encode() as Uint8Array;
    grid.apply(frame);
    assertSame(src, grid);
    expect(frame.length).toBeLessThan(80);
    expect(grid.history.size).toBeGreaterThan(0);
  });

  test('history rows come back on request', () => {
    const src = make({ cols: 20, rows: 5 });
    const enc = new ScreenEncoder(src);
    const grid = new CellGrid();
    for (let i = 0; i < 50; i++) src.write(`row ${i}\r\n`);
    grid.apply(enc.encode(true) as Uint8Array);
    expect(grid.historyLength).toBeGreaterThan(40);
    grid.apply(enc.encodeHistory(7, 0, 3));
    const first = grid.history.get(0);
    expect(first).toBeDefined();
    expect(String.fromCodePoint(...Array.from(first?.cp ?? []).filter((c) => c > 0))).toBe('row 0');
  });

  for (const name of ['cjk', 'htop', 'claude', 'fullscreen', 'bulk']) {
    const file = path.join(REC_DIR, `${name}.rec`);
    test.skipIf(!existsSync(file))(`recording ${name} stays identical frame by frame`, () => {
      const src = make({ cols: 120, rows: 36 });
      const enc = new ScreenEncoder(src);
      const grid = new CellGrid();
      let n = 0;
      for (const c of chunks(file)) {
        src.write(c);
        // A frame every few chunks, as the paced stream would send.
        if (++n % 3 === 0) {
          const f = enc.encode();
          if (f) grid.apply(f);
          assertSame(src, grid);
        }
      }
      const f = enc.encode();
      if (f) grid.apply(f);
      assertSame(src, grid);
    });
  }
});
