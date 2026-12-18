import { beforeAll, describe, expect, test } from 'bun:test';
import { CellGrid } from '../../../../../shared/cell-grid';
import { COLOR_RGB, paletteColor } from '../../../../../shared/cellwire';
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
