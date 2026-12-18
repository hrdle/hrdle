# branch vs b100

- branch: eeb8014c (2026-12-18T15:15:50.498Z)
- b100: eeb8014c (2026-12-18T15:29:16.960Z)

Medians of each case's runs. Change is (after - before) / before.

| scenario | boxes | metric | branch | b100 | change |
|---|---|---|---|---|---|
| fullscreen | 1 | Rex CPU % | 6.1 | 6.2 | +1% |
| fullscreen | 1 | Rex control KiB/s | 1.3 | 1.3 | +0% |
| fullscreen | 1 | backend CPU % | 9.3 | 10.8 | +16% |
| fullscreen | 1 | backend RSS MB | 105 | 109 | +3% |
| fullscreen | 1 | to page KiB/s | 416.2 | 824.2 | +98% |
| fullscreen | 1 | viewports/s | 9.0 | 17.8 | +97% |
| fullscreen | 1 | latency p50 ms | 72 | 68 | -6% |
| fullscreen | 1 | latency p95 ms | 172 | 98 | -43% |
| fullscreen | 1 | scroll ms | n/a | n/a |  |
| fullscreen | 1 | screens match | 1/1 1/1 1/1 | 1/1 | |
| claude | 1 | Rex CPU % | 2.0 | 2.0 | -2% |
| claude | 1 | Rex control KiB/s | 1.5 | 1.5 | +1% |
| claude | 1 | backend CPU % | 2.9 | 3.4 | +16% |
| claude | 1 | backend RSS MB | 104 | 104 | 0% |
| claude | 1 | to page KiB/s | 18.8 | 25.9 | +38% |
| claude | 1 | viewports/s | 7.8 | 13.3 | +70% |
| claude | 1 | latency p50 ms | 51 | 77 | +51% |
| claude | 1 | latency p95 ms | 148 | 100 | -32% |
| claude | 1 | scroll ms | n/a | n/a |  |
| claude | 1 | screens match | 1/1 1/1 1/1 | 1/1 | |
| fullscreen | 4 | Rex CPU % | 17.1 | 17.1 | +0% |
| fullscreen | 4 | Rex control KiB/s | 3.4 | 3.4 | 0% |
| fullscreen | 4 | backend CPU % | 22.3 | 24.0 | +8% |
| fullscreen | 4 | backend RSS MB | 130 | 139 | +7% |
| fullscreen | 4 | to page KiB/s | 1651.2 | 3211.4 | +94% |
| fullscreen | 4 | viewports/s | 21.3 | 41.2 | +94% |
| fullscreen | 4 | latency p50 ms | 101 | 87 | -14% |
| fullscreen | 4 | latency p95 ms | 198 | 101 | -49% |
| fullscreen | 4 | scroll ms | n/a | n/a |  |
| fullscreen | 4 | screens match | 4/4 4/4 4/4 | 4/4 | |
| claude | 4 | Rex CPU % | 3.4 | 3.3 | -1% |
| claude | 4 | Rex control KiB/s | 5.4 | 5.4 | +0% |
| claude | 4 | backend CPU % | 3.5 | 4.0 | +14% |
| claude | 4 | backend RSS MB | 109 | 106 | -2% |
| claude | 4 | to page KiB/s | 60.5 | 74.7 | +24% |
| claude | 4 | viewports/s | 16.1 | 23.5 | +46% |
| claude | 4 | latency p50 ms | 51 | 80 | +57% |
| claude | 4 | latency p95 ms | 149 | 99 | -34% |
| claude | 4 | scroll ms | n/a | n/a |  |
| claude | 4 | screens match | 4/4 4/4 4/4 | 4/4 | |
| claude | 16 | Rex CPU % | 9.0 | 8.9 | 0% |
| claude | 16 | Rex control KiB/s | 27.8 | 27.9 | +0% |
| claude | 16 | backend CPU % | 6.5 | 6.9 | +6% |
| claude | 16 | backend RSS MB | 151 | 152 | +1% |
| claude | 16 | to page KiB/s | 227.2 | 269.8 | +19% |
| claude | 16 | viewports/s | 49.5 | 64.2 | +30% |
| claude | 16 | latency p50 ms | 52 | 68 | +31% |
| claude | 16 | latency p95 ms | 150 | 96 | -36% |
| claude | 16 | scroll ms | n/a | n/a |  |
| claude | 16 | screens match | 16/16 16/16 16/16 | 16/16 | |
| fullscreen | 16 | Rex CPU % | 47.5 | 47.1 | -1% |
| fullscreen | 16 | Rex control KiB/s | 11.6 | 11.5 | -1% |
| fullscreen | 16 | backend CPU % | 61.5 | 68.0 | +11% |
| fullscreen | 16 | backend RSS MB | 197 | 242 | +23% |
| fullscreen | 16 | to page KiB/s | 6458.9 | 12696.1 | +97% |
| fullscreen | 16 | viewports/s | 68.9 | 134.0 | +95% |
| fullscreen | 16 | latency p50 ms | 114 | 83 | -27% |
| fullscreen | 16 | latency p95 ms | 202 | 105 | -48% |
| fullscreen | 16 | scroll ms | n/a | n/a |  |
| fullscreen | 16 | screens match | 16/16 16/16 16/16 | 16/16 | |
| claude | 32 | Rex CPU % | 18.8 | 18.8 | +0% |
| claude | 32 | Rex control KiB/s | 77.2 | 77.4 | +0% |
| claude | 32 | backend CPU % | 9.9 | 10.6 | +7% |
| claude | 32 | backend RSS MB | 216 | 213 | -2% |
| claude | 32 | to page KiB/s | 449.6 | 529.8 | +18% |
| claude | 32 | viewports/s | 94.0 | 118.3 | +26% |
| claude | 32 | latency p50 ms | 49 | 70 | +43% |
| claude | 32 | latency p95 ms | 146 | 98 | -33% |
| claude | 32 | scroll ms | n/a | n/a |  |
| claude | 32 | screens match | 32/32 32/32 32/32 | 32/32 | |

`b100` is `branch` with `PUSH_MIN_INTERVAL_MS` at 100 instead of 200 (`routes/mux/viewport-push.ts`), one run per case, claude and fullscreen only. Not adopted: see the pull request.
