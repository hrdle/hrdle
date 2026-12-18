# cellwire

Send a terminal's **screen**, not its output, and draw it in the browser
without parsing anything there.

The server keeps the terminal state with Ghostty's own `libghostty-vt`
(built to WebAssembly from the official source), compares what each client
was last sent with what the screen holds now, and sends only the cells that
differ. The browser applies those cells to a plain grid and draws it with
WebGPU, every terminal on the page through one GPU device, or with Canvas 2D
where there is no WebGPU.

Status: prototype. Not published; nothing depends on it yet.

```
program -> PTY -> (Rex) -> libghostty-vt (server, wasm)
                                 |  ScreenEncoder: cells that changed since the client's last ack
                                 v
                           CellwireStream --binary frames--> CellGrid --> GpuView / Canvas2DView
                                 ^                                |
                                 +------------- ack <-------------+
```

## Install and build

```bash
bun install
bun run build:wasm    # builds wasm/ghostty-vt.wasm from the official Ghostty source (needs Zig >= 0.17)
bun test
bun run typecheck
```

`build:wasm` clones the `vt-1.1.0` tag of ghostty-org/ghostty and runs
`zig build -Demit-lib-vt -Dtarget=wasm32-freestanding -Doptimize=ReleaseSmall`.
`VT_TAG`, `VT_FEATURES` (for example `-all,+render-state`) and `VT_OPTIMIZE`
change what is built. The official prebuilt `ghostty-vt.wasm` from
`release.files.ghostty.org/libghostty-vt/<version>/` works as well.

## Server side (`cellwire/server`)

```ts
import { LibGhosttyVt, CellwireStream, SnapshotReader } from 'cellwire/server';

const vt = await LibGhosttyVt.load(await Bun.file('wasm/ghostty-vt.wasm').arrayBuffer());

// A terminal of your own...
const term = vt.create({ cols: 120, rows: 36, scrollbackLines: 10_000 });

// ...or one continuing from a snapshot. Rex sends one (GHOSTSNP) at the start
// of every rex.data.terminal.v1 connection; a long one spans many messages,
// and output can follow it in the last. SnapshotReader cuts it out.
const reader = new SnapshotReader();
dataSocket.onmessage = (m) => {
  const p = reader.push(m.data);
  if (!p.snapshot) return;
  // The newest 10,000 rows of scrollback; all of it can be tens of MB.
  const term2 = vt.restore(p.snapshot, { historyRows: 10_000 });
  if (p.rest) term2.write(p.rest);
};

pty.onData((bytes) => {
  term.write(bytes);
  for (const s of streams) s.changed();
});

// One stream per connected client.
const stream = new CellwireStream(term, (frame) => ws.send(frame), { minIntervalMs: 16, window: 2 });
ws.onmessage = (m) => stream.handle(JSON.parse(m.data));   // ack / keyframe / history
ws.onclose = () => stream.close();
```

- `LibGhosttyVt.load(wasm)` compiles the module once. `create()` and
  `restore()` give each terminal **its own wasm instance**, so one terminal's
  memory can never reach another's, and freeing a terminal frees all of it.
- `restore(snapshot, { historyRows })` keeps only the newest rows of the
  snapshot's scrollback (pages arrive newest first, so the rest is never
  decoded). `historyRows: 0` restores the screen alone, from the bytes up to
  the snapshot's READY marker (`SnapshotProgress.readyAt`).
- `VtTerminal` implements `ScreenSource` and adds `write`, `resize`,
  `format('plain' | 'vt' | 'html')` (Ghostty's own formatter), `memoryBytes`
  and `free()`.
- `CellwireStream` paces frames by the client's acknowledgements: at most
  `window` frames in flight, at least `minIntervalMs` apart. Output that
  arrives meanwhile is folded into the next frame, so a slow link gets fewer,
  newer screens rather than a backlog.
- `ScreenEncoder` is the comparison itself, for a transport of your own.
- `ScreenSource` is all the encoder needs; a source other than libghostty-vt
  (Rex itself, one day) can stand in.

## Browser side (`cellwire`, `cellwire/webgpu`, `cellwire/canvas2d`)

```ts
import { CellGrid } from 'cellwire';
import { CellwireGpu } from 'cellwire/webgpu';
import { Canvas2DView } from 'cellwire/canvas2d';

const gpu = await CellwireGpu.create();          // null without WebGPU
const grid = new CellGrid();
const font = { family: '"JetBrains Mono", monospace', size: 14, lineHeight: 1.2 };
const view = gpu ? gpu.createView(canvas, grid, { font }) : new Canvas2DView(canvas, grid, { font });

ws.binaryType = 'arraybuffer';
ws.onmessage = (m) => {
  const r = grid.apply(new Uint8Array(m.data));
  requestAnimationFrame(() => {
    gpu ? gpu.renderAll() : view.render();
    if (r.type === 'frame') ws.send(JSON.stringify({ t: 'ack', seq: r.seq }));
  });
};
```

- `CellGrid` is the screen as typed arrays (`cp`, `st`, `wd`), the style
  table, the cursor and modes, dirty rows, and the history rows fetched so far.
  `text()`, `rowText(y)` and `textRange(from, to)` give the text for copying.
- `CellwireGpu.renderAll()` records every view that changed into one command
  encoder and submits once: a page of 32 terminals is one submit, and one GPU
  device rather than 32 WebGL contexts (Chrome allows 16).
- Glyphs are rasterized once each with the browser's own font stack (so CJK
  and colour emoji come from the system fonts) into one atlas per font.
- Selection, IME and input are not here on purpose: they belong to the DOM
  above the canvas. `GpuView.cellAt(x, y)` maps a pointer to a cell.

## Protocol

Little-endian, binary WebSocket frames from the server; JSON from the client.
The full layout is the comment at the top of `src/protocol.ts`. In short:

- **FRAME**: header (seq, size, cursor, flags, history length, default
  colours), the styles first used in this frame, an optional scroll count,
  then runs of changed cells. A keyframe carries every row.
- **cells** are segments of one style: a run of narrow text as UTF-8, a run of
  wide characters, one grapheme cluster, right halves, or a single cell by
  codepoint. An ASCII cell costs one byte, as it does in the program's output.
- **Styles** are a per-connection table (`fg`, `bg`, attributes, 7 bytes
  each), so a cell refers to its style by a small id.
- **HISTORY** answers `{"t":"history","id","start","count"}` with scrollback
  rows, numbered from the oldest the server holds.
- Client messages: `ack {seq}`, `keyframe`, `history`, and `input` / `resize`
  for the application to route.

## Limits

- Hardware WebGPU draws correctly; a software adapter (headless Chromium with
  no GPU) drew backgrounds only, without an error. A start-up self-test that
  draws one glyph and reads it back, falling back to Canvas 2D, is still to
  be written.
- The Canvas 2D view draws no underline or strikethrough yet.
- No selection or IME layer, no scroll-position UI, no images (Kitty/Sixel),
  no hyperlinks (OSC 8), no blinking, underline style is always single.
- History rows are numbered from the oldest the server holds; once the server
  drops old rows the numbers shift. A monotonic line number is needed before
  this is used for real.
- `libghostty-vt`'s snapshot format (what Rex sends first) is versioned
  separately from the library and is outside its ABI promise.
