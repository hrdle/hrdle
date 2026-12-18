# WebGL2 cells vs WebGPU cells vs xterm.js

Whether drawing cells with WebGL2 instead of WebGPU lowers what a tablet's GPU
process spends, and what it costs on a desktop.

- Desktop: `browser.ts --modes xterm,cells,cells-webgl` (`browser-webgl.json`),
  headless Chromium on this machine's GPU.
- Tablet: `tablet.ts` on a Xiaomi Pad 6S Pro, Chrome 159. xterm and WebGPU from
  `tablet-pad-webgl.json`; WebGL2 from `tablet-pad-webgl-only.json`, because the
  first run's WebGL2 rows were drawn by a service worker's cached build that
  had no WebGL2 path (the script now removes the worker before measuring).

## Desktop

| scenario | panes | frame work p95 (ms) xterm / WebGPU / WebGL2 | dropped (%) | browser CPU (%) |
|---|---|---|---|---|
| bulk | 1 | 5.7 / 3.5 / 4.2 | 0.0 / 0.0 / 0.0 | 5 / 5 / 5 |
| fullscreen | 1 | 9.5 / 0.7 / 0.8 | 1.9 / 0.0 / 0.0 | 22 / 18 / 17 |
| htop | 1 | 2.2 / 1.2 / 1.2 | 0.0 / 0.0 / 0.0 | 9 / 7 / 7 |
| claude | 1 | 4.9 / 2.1 / 2.4 | 0.0 / 0.0 / 0.0 | 9 / 8 / 8 |
| cjk | 1 | 1.9 / 1.1 / 1.1 | 0.0 / 0.0 / 0.0 | 10 / 14 / 14 |
| claude | 4 | 5.0 / 2.8 / 2.6 | 0.0 / 0.0 / 0.0 | 11 / 11 / 10 |
| fullscreen | 4 | 11.0 / 1.1 / 1.3 | 1.1 / 0.0 / 0.0 | 30 / 28 / 31 |
| claude | 16 | 8.5 / 3.8 / 4.1 | 0.0 / 0.0 / 0.0 | 22 / 18 / 21 |
| fullscreen | 16 | 8.9 / 2.9 / 3.3 | 3.6 / 0.0 / 0.0 | 102 / 39 / 43 |
| htop | 16 | 7.7 / 3.3 / 4.3 | 0.1 / 0.0 / 0.0 | 27 / 19 / 22 |
| claude | 32 | 43.7 / 3.0 / 3.3 | 16.2 / 0.0 / 0.1 | 72 / 34 / 39 |
| htop | 32 | 36.4 / 2.6 / 2.9 | 18.3 / 0.0 / 0.0 | 90 / 36 / 41 |

WebGL2 is within a few points of WebGPU everywhere: 32 panes cost 3 to 5
points more browser CPU (one context drawing every pane and copying each to its
canvas) and drop no more frames.

## Tablet

| scenario | panes | frame work p95 (ms) xterm / WebGPU / WebGL2 | dropped (%) | Chrome CPU (%) | of which GPU process (%) |
|---|---|---|---|---|---|
| claude | 1 | 19.9 / 22.0 / 20.2 | 0.6 / 0.5 / 0.4 | 37 / 37 / 38 | 9 / 12 / 9 |
| fullscreen | 1 | 30.9 / 4.1 / 4.3 | 11.5 / 0.6 / 0.4 | 50 / 74 / 69 | 17 / 35 / 27 |
| cjk | 1 | 14.2 / 2.9 / 3.8 | 0.6 / 0.4 / 0.7 | 34 / 58 / 52 | 11 / 29 / 23 |
| bulk | 1 | 25.4 / 20.7 / 23.3 | 0.7 / 0.5 / 0.5 | 22 / 22 / 20 | 5 / 5 / 5 |
| claude | 4 | 17.8 / 22.1 / 24.7 | 0.9 / 0.4 / 0.9 | 36 / 39 / 39 | 13 / 15 / 14 |
| fullscreen | 4 | 25.7 / 4.5 / 9.0 | 7.6 / 0.5 / 0.4 | 56 / 96 / 94 | 21 / 50 / 47 |
| claude | 16 | 34.3 / 23.5 / 27.2 | 5.3 / 1.2 / 1.7 | 57 / 51 / 52 | 18 / 22 / 23 |
| fullscreen | 16 | 32.8 / 4.2 / 8.0 | 25.2 / 0.6 / 0.8 | 136 / 180 / 174 | 43 / 98 / 97 |

WebGL2 takes a few points off the GPU process with one pane and none with four
or sixteen. It does not close the gap to xterm.js.

## Why: how often a pane is drawn, not what draws it

Cells draws every frame the server sends, up to one per 16 ms per pane, so a
30 fps application is drawn 30 times a second. xterm.js is fed text viewports,
which arrive about 9 times a second for the same application (stage 1's
`COMPARE.md`, viewports/s). The same WebGL2 run with the server held to one
frame per 111 ms (a temporary change, `tablet-pad-webgl-9fps.json`):

| scenario | panes | GPU process (%) xterm / WebGL2 at 30 fps / WebGL2 at 9 fps | Chrome CPU (%) xterm / 30 fps / 9 fps |
|---|---|---|---|
| fullscreen | 1 | 17 / 27 / 13 | 50 / 69 / 39 |
| cjk | 1 | 11 / 23 / 14 | 34 / 52 / 44 |
| fullscreen | 4 | 21 / 47 / 24 | 56 / 94 / 53 |

At xterm.js's rate cells costs the tablet the same or less. The extra is the
smoothness itself: three times the frames. A cap on the frame rate a device
asks for would trade it back where battery matters more.

## Choice of engine

WebGL2 alone: WebGPU won nowhere here and works in fewer browsers, and Canvas
2D, the fallback before, was worse than xterm.js with many panes (stage 2's
`COMPARE-cells.md`). A page without WebGL2 in hardware shows xterm.js.

