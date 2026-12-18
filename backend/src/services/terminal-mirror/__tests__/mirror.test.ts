import { describe, expect, it } from 'bun:test';
import { MIRROR_HISTORY_ROWS, TerminalMirror } from '../mirror';
import { loadVt } from '../vt';

const enc = (s: string) => Buffer.from(s, 'utf8');
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping escape sequences
const plain = (s: string) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trimEnd();
const rows = (m: TerminalMirror) => (m.screen()?.text ?? '').split('\n').map(plain);

const TOKEN = 13277762084861432494n;

function welcome(token = TOKEN): Buffer {
  const b = Buffer.alloc(32);
  b[0] = 0x81;
  b.writeBigUInt64LE(token, 24);
  return b;
}

const resizeApc = (cols: number, rows: number, token = TOKEN) =>
  enc(`\x1b_rex1;${token};{"type":"resize","cols":${cols},"rows":${rows},"cell_width_px":8,"cell_height_px":16}\x1b\\`);

/** A snapshot of a terminal fed `text`, as a Rex data connection would send it. */
async function snapshotOf(cols: number, rowCount: number, text: string): Promise<Buffer> {
  const vt = await loadVt();
  const t = vt.create(cols, rowCount, 64 * 1024 * 1024);
  t.write(enc(text));
  const snap = Buffer.from(t.snapshot());
  t.free();
  return snap;
}

async function opened(cols: number, rowCount: number, text: string): Promise<TerminalMirror> {
  const m = new TerminalMirror(await loadVt());
  expect(m.push(welcome())).toBeNull();
  expect(m.push(await snapshotOf(cols, rowCount, text))).toBeNull();
  expect(m.ready).toBe(true);
  return m;
}

describe('TerminalMirror', () => {
  it('starts from the snapshot and follows the output after it', async () => {
    const m = await opened(20, 3, 'one\r\ntwo\r\n');
    expect(m.push(enc('three'))?.toString()).toBe('three');
    expect(rows(m)).toEqual(['one', 'two', 'three']);
    expect(m.screen()?.cursor).toEqual({ x: 5, y: 2, visible: true });
  });

  it('reads a snapshot spread over several messages, and the output sharing its last one', async () => {
    const vt = await loadVt();
    const snap = await snapshotOf(20, 3, 'a\r\nb\r\n');
    const m = new TerminalMirror(vt);
    m.push(welcome());
    const cut = Math.floor(snap.length / 3);
    expect(m.push(snap.subarray(0, cut))).toBeNull();
    expect(m.ready).toBe(false);
    expect(m.push(snap.subarray(cut, cut * 2))).toBeNull();
    const out = m.push(Buffer.concat([snap.subarray(cut * 2), enc('c')]));
    expect(out?.toString()).toBe('c');
    expect(rows(m)).toEqual(['a', 'b', 'c']);
  });

  it('restores the history the page can scroll to from a longer one, newest first', async () => {
    const total = 20_000;
    const lines = Array.from({ length: total }, (_, i) => `row ${i} ${'x'.repeat(100)}`).join('\r\n');
    const m = await opened(120, 4, lines);
    const s = m.screen();
    expect(s?.historyRows).toBeGreaterThanOrEqual(MIRROR_HISTORY_ROWS);
    expect(s?.historyRows).toBeLessThan(total / 2);
    const recent = (m.recent() ?? '').split('\n').map(plain);
    expect(recent.at(-1)).toStartWith(`row ${total - 1} `);
  });

  it('keeps the history the page can scroll to as output goes on, 300 columns wide', async () => {
    const m = await opened(300, 30, '');
    let low = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 6000; i++) {
      m.push(enc(`\x1b[3${i % 8}mrow ${i} ${'x'.repeat(280)}\r\n`));
      if (i > 2000) low = Math.min(low, m.screen()?.historyRows ?? 0);
    }
    expect(low).toBeGreaterThanOrEqual(MIRROR_HISTORY_ROWS);
    expect(m.memoryBytes).toBeLessThan(8 * 1024 * 1024);
  });

  it('resizes where the connection marks it', async () => {
    const m = await opened(20, 3, 'x');
    m.push(Buffer.concat([resizeApc(30, 5), enc('\r\n123456789012345678901234567890')]));
    const s = m.screen();
    expect(s?.cols).toBe(30);
    expect(s?.rows).toBe(5);
    expect(rows(m)[1]).toBe('123456789012345678901234567890');
  });

  it('takes a resize whose mark is split across messages, in order', async () => {
    const m = await opened(20, 3, '');
    const apc = resizeApc(40, 6);
    m.push(Buffer.concat([enc('before'), apc.subarray(0, 12)]));
    expect(m.screen()?.cols).toBe(20);
    m.push(Buffer.concat([apc.subarray(12), enc(`\r\n${'y'.repeat(35)}`)]));
    expect(m.screen()?.cols).toBe(40);
    expect(rows(m).slice(0, 2)).toEqual(['before', 'y'.repeat(35)]);
  });

  it('ignores a resize mark the program wrote, which lacks the token', async () => {
    const m = await opened(20, 3, '');
    m.push(Buffer.concat([resizeApc(80, 10, 42n), enc('ok')]));
    expect(m.screen()?.cols).toBe(20);
    expect(rows(m)[0]).toBe('ok');
  });

  it('stays off when the connection opens without a snapshot', async () => {
    const m = new TerminalMirror(await loadVt());
    m.push(welcome());
    expect(m.push(enc('plain output'))?.toString()).toBe('plain output');
    expect(m.ready).toBe(false);
    expect(m.screen()).toBeNull();
  });

  it('stays off when the snapshot cannot be decoded', async () => {
    const m = new TerminalMirror(await loadVt());
    m.push(welcome());
    const snap = await snapshotOf(20, 3, 'z');
    snap[20] ^= 0xff;
    m.push(snap);
    expect(m.ready).toBe(false);
  });
});
