import { beforeAll, describe, expect, test } from 'bun:test';
import { CellGrid } from '../../../../../shared/cell-grid';
import { COLOR_RGB, FLAG_KEYFRAME, MSG_FRAME, paletteColor, SEG_NARROW, Writer } from '../../../../../shared/cellwire';
import { CellEncoder, CellScreen } from '../cells';
import { loadVt, type VtModule } from '../vt';

let vt: VtModule;
beforeAll(async () => {
  vt = await loadVt();
});

const enc = new TextEncoder();

function mismatches(screen: CellScreen, grid: CellGrid): string[] {
  const out: string[] = [];
  if (grid.cols !== screen.cols || grid.rows !== screen.rows) return [`size ${grid.cols}x${grid.rows} != ${screen.cols}x${screen.rows}`];
  for (let i = 0; i < screen.cols * screen.rows; i++) {
    const s = grid.styles[grid.st[i]];
    const at = `(${i % screen.cols},${Math.floor(i / screen.cols)})`;
    if (grid.cp[i] !== screen.cp[i]) out.push(`${at} cp ${grid.cp[i]} != ${screen.cp[i]}`);
    if (grid.wd[i] !== screen.wd[i]) out.push(`${at} wd ${grid.wd[i]} != ${screen.wd[i]}`);
    if ((grid.clusters.get(i) ?? '') !== (screen.clusters.get(i) ?? '')) out.push(`${at} cluster`);
    if (screen.wd[i] !== 0 && (s.fg !== screen.fg[i] || s.bg !== screen.bg[i] || s.attrs !== screen.attrs[i])) {
      out.push(`${at} style ${JSON.stringify(s)} != ${screen.fg[i]}/${screen.bg[i]}/${screen.attrs[i]}`);
    }
  }
  if (grid.cursor.x !== screen.cursor.x || grid.cursor.y !== screen.cursor.y || grid.cursor.visible !== screen.cursor.visible) out.push('cursor');
  if (grid.altScreen !== screen.altScreen) out.push('altScreen');
  if (grid.bracketedPaste !== screen.bracketedPaste) out.push('bracketedPaste');
  if (grid.history !== screen.history) out.push('history');
  return out.slice(0, 10);
}

function setup(cols = 40, rows = 10) {
  const term = vt.create(cols, rows, 1 << 20);
  const screen = new CellScreen(term);
  const encoder = new CellEncoder();
  const grid = new CellGrid();
  const step = (output: string, keyframe = false) => {
    term.write(enc.encode(output));
    screen.sync();
    const frame = encoder.encode(screen, 0, keyframe);
    if (frame) grid.apply(frame);
    return frame;
  };
  return { term, screen, encoder, grid, step };
}

describe('cell frames', () => {
  test('a keyframe rebuilds the screen with colors left unresolved', () => {
    const { screen, grid, step } = setup();
    step(
      'plain \x1b[31mred\x1b[0m \x1b[38;5;200mpink\x1b[0m \x1b[38;2;1;2;3mrgb\x1b[0m\r\n' +
        '\x1b[1;4mbold under\x1b[0m \x1b[7minverse\x1b[0m \x1b[2mfaint\x1b[0m\r\n' +
        '日本語の行 wide\r\n' +
        '\x1b[44m\x1b[K\x1b[0mblue row\r\n',
    );
    expect(mismatches(screen, grid)).toEqual([]);
    const at = (x: number, y: number) => grid.styles[grid.st[y * grid.cols + x]];
    expect(at(6, 0).fg).toBe(paletteColor(1));
    expect(at(10, 0).fg).toBe(paletteColor(200));
    expect(at(15, 0).fg).toBe(COLOR_RGB + 0x010203);
    expect(at(30, 3).bg).toBe(paletteColor(4));
    expect(grid.wd[2 * grid.cols]).toBe(2);
    expect(grid.wd[2 * grid.cols + 1]).toBe(0);
    expect(grid.rowText(2).trimEnd()).toBe('日本語の行 wide');
  });

  test('grapheme clusters keep every codepoint', () => {
    const { screen, grid, step } = setup();
    step('a\u{1F44D}\u{1F3FD}b \u{1F1EF}\u{1F1F5} e\u0301\r\n');
    expect(mismatches(screen, grid)).toEqual([]);
    expect([...grid.clusters.values()]).toContain('e\u0301');
  });

  test('later frames carry only what changed, and scrolling moves rows instead of resending them', () => {
    const { screen, grid, step } = setup(80, 24);
    for (let i = 0; i < 24; i++) step(`line ${i} ${'x'.repeat(60)}\r\n`);
    expect(mismatches(screen, grid)).toEqual([]);
    const typed = step('a');
    expect(typed?.length ?? 0).toBeLessThan(60);
    const scrolled = step(`\r\nnew line ${'y'.repeat(60)}\r\n`);
    expect(mismatches(screen, grid)).toEqual([]);
    expect(scrolled?.length ?? 0).toBeLessThan(300);
  });

  test('nothing changed means no frame', () => {
    const { screen, encoder, step } = setup();
    step('hello');
    screen.sync();
    expect(encoder.encode(screen, 0, false)).toBeNull();
  });

  test('two clients of one screen each converge, whenever they look', () => {
    const { screen, grid, step } = setup();
    const late = new CellEncoder();
    const lateGrid = new CellGrid();
    step('first\r\n');
    step('second\r\n\x1b[32mgreen\x1b[0m');
    const f = late.encode(screen, 0, false);
    if (f) lateGrid.apply(f);
    step('\x1b[2;1Hmoved');
    const g = late.encode(screen, 0, false);
    if (g) lateGrid.apply(g);
    expect(mismatches(screen, grid)).toEqual([]);
    expect(mismatches(screen, lateGrid)).toEqual([]);
  });

  test('a resize and the alternate screen come through', () => {
    const { term, screen, grid, step } = setup();
    step('before\r\n\x1b[?2004h');
    term.resize(30, 8);
    step('\x1b[?1049h\x1b[Halt screen\x1b[?25l');
    expect(grid.cols).toBe(30);
    expect(grid.altScreen).toBe(true);
    expect(grid.bracketedPaste).toBe(true);
    expect(grid.cursor.visible).toBe(false);
    expect(mismatches(screen, grid)).toEqual([]);
    step('\x1b[?1049l\x1b[?25h');
    expect(grid.altScreen).toBe(false);
    expect(mismatches(screen, grid)).toEqual([]);
  });

  test('a full-screen program redrawing every cell stays in step', () => {
    const { screen, grid, step } = setup(60, 20);
    for (let frame = 0; frame < 30; frame++) {
      let out = '\x1b[H';
      for (let y = 0; y < 20; y++) {
        out += `\x1b[${y + 1};1H`;
        for (let x = 0; x < 60; x++) out += `\x1b[38;5;${(x + y + frame) % 256}m${String.fromCharCode(65 + ((x * y + frame) % 26))}`;
      }
      step(out);
    }
    expect(mismatches(screen, grid)).toEqual([]);
  });

  test('switching a view to another screen diffs against what the client has', () => {
    const { screen, grid, encoder, step } = setup();
    step('live screen\r\n');
    const other = vt.create(40, 10, 0);
    other.write(enc.encode('scrolled view\r\nrow 2'));
    const view = new CellScreen(other);
    view.sync();
    const f = encoder.encode(view, 5, false);
    if (f) grid.apply(f);
    expect(grid.offset).toBe(5);
    expect(mismatches(view, grid)).toEqual([]);
    screen.sync();
    const back = encoder.encode(screen, 0, false);
    if (back) grid.apply(back);
    expect(grid.offset).toBe(0);
    expect(mismatches(screen, grid)).toEqual([]);
  });
});

describe('a frame that is not one', () => {
  const screen = (cols: number, rows: number) => {
    const { term, screen, encoder } = setup(cols, rows);
    let out = '\x1b[2;3H';
    for (let y = 0; y < rows; y++) out += `\x1b[${y + 1};1H\x1b[3${y % 8};1mrow ${y} \x1b[38;2;${y};20;30mplain\x1b[0m 日本語 e\u0301 \u{1f468}\u200d\u{1f469} ${'x'.repeat(y)}`;
    term.write(enc.encode(out));
    screen.sync();
    const frame = encoder.encode(screen, 0, true);
    if (!frame) throw new Error('no frame');
    return frame;
  };
  /** Applies it to a new grid; the time it took, and whether it was refused. */
  const read = (bytes: Uint8Array) => {
    const at = performance.now();
    let refused = false;
    try {
      new CellGrid().apply(bytes);
    } catch {
      refused = true;
    }
    return { refused, ms: performance.now() - at };
  };

  test('is refused wherever it is cut', () => {
    const frame = screen(80, 12);
    expect(read(frame).refused).toBe(false);
    const accepted: number[] = [];
    let slowest = 0;
    for (let n = 0; n < frame.length; n++) {
      const { refused, ms } = read(frame.subarray(0, n));
      if (!refused) accepted.push(n);
      slowest = Math.max(slowest, ms);
    }
    expect(accepted).toEqual([]);
    expect(slowest).toBeLessThan(500);
  });

  test('comes to an end whatever its bytes are', () => {
    // A fixed sequence, so that a failure can be run again.
    let seed = 1;
    const byte = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed >>> 24;
    };
    const frame = screen(80, 12);
    let slowest = 0;
    for (let i = 0; i < 3000; i++) {
      const bytes = i % 3 === 0 ? Uint8Array.from({ length: byte() * 4 }, byte) : frame.slice();
      if (i % 3 === 0) bytes[0] = frame[0];
      // Past the header for some, whose sizes would refuse nearly all of them.
      else for (let k = 0; k <= i % 7; k++) bytes[(i % 3 === 1 ? 0 : 22) + ((byte() * 256 + byte()) % (frame.length - 22))] = byte();
      slowest = Math.max(slowest, read(bytes).ms);
    }
    expect(slowest).toBeLessThan(500);
  });

  test('is refused for a count or a size its bytes cannot hold', () => {
    const header = (cols: number, rows: number) => {
      const w = new Writer();
      w.u8(MSG_FRAME);
      w.u8(FLAG_KEYFRAME);
      w.u32(1);
      w.u16(cols);
      w.u16(rows);
      w.u16(0);
      w.u16(0);
      w.u32(0);
      w.u32(0);
      return w;
    };
    const frame = (values: number[], cols = 80, rows = 24) => {
      const w = header(cols, rows);
      for (const v of values) w.varint(v);
      return w.written();
    };
    const huge = 2 ** 50;
    expect(read(frame([0, 0, 0])).refused).toBe(false);
    for (const values of [[huge], [0, 0, huge], [0, 0, 1, 0, 0, huge], [0, 0, 1, 0, 0, 1, SEG_NARROW, huge], [0, 0, 1, huge, 0, 0], [0, 0, 1, 0, huge, 0]]) {
      expect(read(frame(values)).refused).toBe(true);
    }
    expect(read(frame([0, 0, 0], 65535, 65535)).refused).toBe(true);
    const endless = header(80, 24);
    endless.append(new Uint8Array(4000).fill(0xff));
    expect(read(endless.written()).refused).toBe(true);
  });
});
