# Cells (stage 2) vs xterm.js

What a page costs to show terminals when the server sends changed cells and the
page draws them (cells), against xterm.js fed text viewports (xterm), on the
same server.

- Desktop: `browser.ts`, headless Chromium on this machine's GPU (AMD RDNA 2,
  WebGPU over Vulkan), against a Rex and a backend of the bench's own.
  base-xterm is main at 323eb0b2, the others this branch (f637e9e3 and after). Cases with full-screen
  redraws and CJK were run again (`browser-rerun.json`) after the backend's
  cell reading was made cheaper, and those numbers are the ones below.
- Tablet: `tablet.ts`, Chrome 159 on a Xiaomi Pad 6S Pro (Adreno, dpr 2.5),
  against a dev server built from this branch.
- Scenarios are `play.ts`: recorded Claude Code and htop sessions, 30 fps
  full-screen repaints (`fullscreen`), CJK and emoji lines (`cjk`), 1.5 MB of
  fast output (`bulk`).

Modes: cells is WebGPU with per-message deflate; cells-nodeflate turns deflate
off (`<BINARY>_WS_DEFLATE=0`); cells-2d hides WebGPU from the page, so cells
falls back to Canvas 2D.

## Desktop

### Bytes to the browser (KiB/s, on the wire, TLS included)

| scenario | panes | base-xterm | xterm | cells | cells-nodeflate | cells-2d |
|---|---|---|---|---|---|---|
| bulk | 1 | 1 | 1 | 1 | 1 | 1 |
| fullscreen | 1 | 412 | 413 | 41 | 291 | 41 |
| htop | 1 | 42 | 42 | 2 | 8 | 2 |
| claude | 1 | 15 | 15 | 1 | 3 | 1 |
| cjk | 1 | 30 | 30 | 1 | 3 | 1 |
| claude | 4 | 49 | 49 | 3 | 10 | 3 |
| fullscreen | 4 | 650 | 650 | 119 | 461 | 125 |
| claude | 16 | 173 | 172 | 7 | 21 | 7 |
| fullscreen | 16 | 5056 | 5061 | 254 | 1237 | 114 |
| htop | 16 | 455 | 455 | 8 | 92 | 8 |
| claude | 32 | 385 | 385 | 16 | 103 | 15 |
| htop | 32 | 869 | 869 | 13 | 152 | 12 |

### Page work per frame, p95 (ms)

| scenario | panes | base-xterm | xterm | cells | cells-nodeflate | cells-2d |
|---|---|---|---|---|---|---|
| bulk | 1 | 5.8 | 7.2 | 3.4 | 4.1 | 8.8 |
| fullscreen | 1 | 10.3 | 11.5 | 0.7 | 0.7 | 12.8 |
| htop | 1 | 2.0 | 2.0 | 1.2 | 1.2 | 11.2 |
| claude | 1 | 4.2 | 3.8 | 2.2 | 2.3 | 9.6 |
| cjk | 1 | 2.0 | 1.9 | 1.0 | 1.0 | 9.1 |
| claude | 4 | 5.0 | 4.9 | 3.0 | 2.9 | 17.7 |
| fullscreen | 4 | 9.0 | 9.7 | 1.2 | 1.1 | 22.8 |
| claude | 16 | 7.9 | 9.6 | 3.7 | 3.8 | 54.2 |
| fullscreen | 16 | 8.5 | 8.3 | 2.7 | 2.8 | 146.6 |
| htop | 16 | 7.8 | 7.3 | 3.3 | 3.2 | 55.7 |
| claude | 32 | 44.1 | 44.7 | 4.0 | 3.1 | 77.4 |
| htop | 32 | 35.2 | 37.5 | 2.7 | 2.9 | 66.5 |

### Dropped frames (%)

| scenario | panes | base-xterm | xterm | cells | cells-nodeflate | cells-2d |
|---|---|---|---|---|---|---|
| bulk | 1 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| fullscreen | 1 | 1.7 | 2.0 | 0.0 | 0.0 | 1.5 |
| htop | 1 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| claude | 1 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| cjk | 1 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| claude | 4 | 0.0 | 0.0 | 0.0 | 0.0 | 0.1 |
| fullscreen | 4 | 1.5 | 1.3 | 0.0 | 0.0 | 16.1 |
| claude | 16 | 0.0 | 0.0 | 0.0 | 0.0 | 12.7 |
| fullscreen | 16 | 3.6 | 3.5 | 0.0 | 0.0 | 76.9 |
| htop | 16 | 0.0 | 0.0 | 0.0 | 0.0 | 23.3 |
| claude | 32 | 17.3 | 17.6 | 0.0 | 0.0 | 20.1 |
| htop | 32 | 21.0 | 21.2 | 0.0 | 0.0 | 32.0 |

### Browser CPU, every Chromium process (%)

| scenario | panes | base-xterm | xterm | cells | cells-nodeflate | cells-2d |
|---|---|---|---|---|---|---|
| bulk | 1 | 4 | 4 | 4 | 4 | 6 |
| fullscreen | 1 | 21 | 21 | 18 | 18 | 100 |
| htop | 1 | 9 | 9 | 7 | 7 | 15 |
| claude | 1 | 9 | 9 | 8 | 8 | 12 |
| cjk | 1 | 10 | 9 | 14 | 14 | 38 |
| claude | 4 | 12 | 11 | 10 | 10 | 19 |
| fullscreen | 4 | 29 | 29 | 27 | 28 | 156 |
| claude | 16 | 22 | 22 | 20 | 18 | 52 |
| fullscreen | 16 | 103 | 102 | 37 | 38 | 158 |
| htop | 16 | 27 | 27 | 19 | 20 | 78 |
| claude | 32 | 74 | 76 | 34 | 34 | 76 |
| htop | 32 | 94 | 95 | 36 | 35 | 114 |

### Backend CPU (%)

| scenario | panes | base-xterm | xterm | cells | cells-nodeflate | cells-2d |
|---|---|---|---|---|---|---|
| bulk | 1 | 2 | 2 | 2 | 2 | 2 |
| fullscreen | 1 | 6 | 6 | 20 | 20 | 17 |
| htop | 1 | 2 | 2 | 3 | 3 | 3 |
| claude | 1 | 2 | 2 | 2 | 2 | 2 |
| cjk | 1 | 2 | 2 | 5 | 7 | 6 |
| claude | 4 | 2 | 2 | 3 | 4 | 3 |
| fullscreen | 4 | 18 | 18 | 32 | 32 | 33 |
| claude | 16 | 5 | 5 | 7 | 7 | 6 |
| fullscreen | 16 | 60 | 63 | 92 | 92 | 76 |
| htop | 16 | 5 | 6 | 10 | 9 | 9 |
| claude | 32 | 8 | 8 | 11 | 11 | 11 |
| htop | 32 | 8 | 8 | 13 | 14 | 13 |

### Reconnect: bytes until every pane is drawn again (KiB)

| scenario | panes | base-xterm | xterm | cells | cells-nodeflate | cells-2d |
|---|---|---|---|---|---|---|
| bulk | 1 | 13 | 9 | 8 | 12 | 6 |
| fullscreen | 1 | 7 | 7 | 7 | 13 | 8 |
| htop | 1 | 29 | 29 | 7 | 15 | 7 |
| claude | 1 | 19 | 19 | 9 | 16 | 9 |
| cjk | 1 | 20 | 20 | 7 | 14 | 7 |
| claude | 4 | 47 | 47 | 19 | 38 | 12 |
| fullscreen | 4 | 12 | 12 | 9 | 26 | 9 |
| claude | 16 | 172 | 179 | 26 | 111 | 26 |
| fullscreen | 16 | 29 | 29 | 20 | 78 | 20 |
| htop | 16 | 238 | 238 | 22 | 86 | 22 |
| claude | 32 | 278 | 278 | 33 | 158 | 46 |
| htop | 32 | 435 | 435 | 37 | 119 | 37 |

## Tablet

Bytes here are what the page received after inflating, not what crossed the
network: deflate is undone by the browser before the page sees a message.

| scenario | panes | frame work p95 (ms) xterm / cells | dropped (%) xterm / cells | page main thread (%) xterm / cells | Chrome CPU (%) xterm / cells | of which GPU process xterm / cells | bytes (KiB/s) xterm / cells |
|---|---|---|---|---|---|---|---|
| claude | 1 | 20.6 / 21.3 | 0.6 / 0.3 | 9 / 9 | 34 / 38 | 9 / 12 | 11 / 3 |
| fullscreen | 1 | 30.5 / 3.7 | 11.2 / 0.5 | 18 / 17 | 51 / 76 | 17 / 36 | 388 / 272 |
| cjk | 1 | 14.6 / 3.5 | 0.7 / 0.6 | 11 / 12 | 36 / 62 | 11 / 30 | 19 / 3 |
| bulk | 1 | 17.7 / 33.2 | 1.2 / 0.5 | 6 / 6 | 21 / 20 | 5 / 6 | 2 / 1 |
| claude | 4 | 19.2 / 22.9 | 0.9 / 0.6 | 11 / 10 | 36 / 38 | 12 / 15 | 33 / 11 |
| fullscreen | 4 | 27.8 / 4.5 | 10.1 / 0.3 | 19 / 20 | 56 / 92 | 20 / 48 | 490 / 342 |
| claude | 16 | 34.1 / 23.7 | 5.1 / 1.4 | 23 / 14 | 59 / 52 | 18 / 22 | 93 / 27 |
| fullscreen | 16 | 36.9 / 4.5 | 24.4 / 0.9 | 49 / 24 | 128 / 169 | 40 / 92 | 1312 / 911 |

bulk is one burst in the first second, so its frame time is a p95 of a handful of
frames and moves between runs (11.9 ms for cells in an earlier run).

Every case was measured with the page in front the whole time: a case in which
it went to the background (another tab brought forward) is measured again,
since the page then stops drawing and the other tab's work is counted.

### Where the tablet's GPU process time comes from

A page holding nothing but one full-screen canvas (3047x1505 device pixels)
cleared 30 times a second, nothing drawn on it, three runs of 15 s each:

| | renderer process | GPU process |
|---|---|---|
| WebGL2 | 27-30% | 27-30% |
| WebGPU | 28-29% | 43-49% |

WebGPU's present costs this device's GPU process about 17 points more than
WebGL's at the same rate, before anything is drawn. Every pane is a canvas of
its own, so the difference grows with the panes.

## Backend cost of one cell frame

Measured outside the server: a 120x36 libghostty terminal fed the fullscreen
scenario's frames, then `CellScreen.sync` and `CellEncoder.encode`.

| | per frame |
|---|---|
| VT parse (`write`) | 0.9 ms |
| read cells (`sync`), before | 2.3 ms |
| read cells (`sync`), after | 1.3 ms |
| encode | 0.27 ms |
| deflate | 0.2 ms |

The time went to a `DataView` made per cell and to manifest lookups per row.
What remains is mostly one call into the module per distinct style in a row:
style ids belong to the page a row is on, so they are not cached across rows.

## Pros and cons

| | Measured | Acceptable? |
|---|---|---|
| Bytes to the browser | 10-50x fewer with deflate (fullscreen x16: 5061 to 254 KiB/s; claude x32: 385 to 16) | Pro |
| Reconnect | claude x32: 278 to 33 KiB before every pane is back | Pro |
| Dropped frames, many panes | claude x32: 17.6% to 0%; htop x32: 21% to 0% (desktop) | Pro |
| Page work per frame | htop x32 p95: 37.5 to 2.7 ms; tablet fullscreen: 30.5 to 3.7 ms | Pro |
| Browser CPU, desktop | claude x32: 76% to 34%; fullscreen x16: 102% to 37% | Pro |
| Backend CPU | +1 to 5 points for agents and htop; fullscreen x16: 63% to 92% | Acceptable: the extra is 30 fps full-screen apps, the case the page gains most in |
| Tablet GPU process | +3 to 4 points for agents; fullscreen and cjk: +19 to 52 points | A cost of WebGPU on Android, not of this code (table above). Acceptable while cells is a choice a device makes; a reason not to make it the default on Android yet |
| Canvas 2D fallback | Worse than xterm.js with many panes (claude x16: 54 ms p95, 12.7% dropped) | Only where WebGPU fails its self-test, on a device that chose cells |
| Without deflate | 3-11x the bytes of deflated cells, still below xterm.js | Deflate stays on |
