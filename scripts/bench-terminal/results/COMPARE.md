# main vs branch

- main: eeb8014c (2026-12-18T14:46:43.093Z)
- branch: eeb8014c (2026-12-18T15:15:50.498Z)

Medians of each case's runs. Change is (after - before) / before.

| scenario | boxes | metric | main | branch | change |
|---|---|---|---|---|---|
| bulk | 1 | Rex CPU % | 8.6 | 2.7 | -69% |
| bulk | 1 | Rex control KiB/s | 129.6 | 0.9 | -99% |
| bulk | 1 | backend CPU % | 2.6 | 3.0 | +15% |
| bulk | 1 | backend RSS MB | 105 | 107 | +2% |
| bulk | 1 | to page KiB/s | 5.3 | 5.3 | +0% |
| bulk | 1 | viewports/s | 5.2 | 5.2 | +0% |
| bulk | 1 | latency p50 ms | 101 | 52 | -49% |
| bulk | 1 | latency p95 ms | 198 | 152 | -23% |
| bulk | 1 | scroll ms | 67.3 | 3.3 | -95% |
| bulk | 1 | screens match | 1/1 1/1 1/1 | 1/1 1/1 1/1 | |
| fullscreen | 1 | Rex CPU % | 13.2 | 6.1 | -54% |
| fullscreen | 1 | Rex control KiB/s | 73.6 | 1.3 | -98% |
| fullscreen | 1 | backend CPU % | 6.7 | 9.3 | +38% |
| fullscreen | 1 | backend RSS MB | 96 | 105 | +10% |
| fullscreen | 1 | to page KiB/s | 416.5 | 416.2 | 0% |
| fullscreen | 1 | viewports/s | 9.2 | 9.0 | -2% |
| fullscreen | 1 | latency p50 ms | 102 | 72 | -29% |
| fullscreen | 1 | latency p95 ms | 198 | 172 | -13% |
| fullscreen | 1 | scroll ms | n/a | n/a |  |
| fullscreen | 1 | screens match | 1/1 1/1 1/1 | 1/1 1/1 1/1 | |
| htop | 1 | Rex CPU % | 7.4 | 2.2 | -70% |
| htop | 1 | Rex control KiB/s | 31.9 | 1.0 | -97% |
| htop | 1 | backend CPU % | 3.1 | 3.6 | +18% |
| htop | 1 | backend RSS MB | 87 | 102 | +17% |
| htop | 1 | to page KiB/s | 45.9 | 45.9 | +0% |
| htop | 1 | viewports/s | 8.9 | 8.9 | +0% |
| htop | 1 | latency p50 ms | 101 | 51 | -50% |
| htop | 1 | latency p95 ms | 196 | 150 | -23% |
| htop | 1 | scroll ms | n/a | n/a |  |
| htop | 1 | screens match | 1/1 1/1 1/1 | 1/1 1/1 1/1 | |
| claude | 1 | Rex CPU % | 6.3 | 2.0 | -67% |
| claude | 1 | Rex control KiB/s | 24.8 | 1.5 | -94% |
| claude | 1 | backend CPU % | 2.6 | 2.9 | +14% |
| claude | 1 | backend RSS MB | 86 | 104 | +21% |
| claude | 1 | to page KiB/s | 18.9 | 18.8 | 0% |
| claude | 1 | viewports/s | 7.9 | 7.8 | -1% |
| claude | 1 | latency p50 ms | 102 | 51 | -50% |
| claude | 1 | latency p95 ms | 196 | 148 | -24% |
| claude | 1 | scroll ms | n/a | n/a |  |
| claude | 1 | screens match | 1/1 1/1 1/1 | 1/1 1/1 1/1 | |
| cjk | 1 | Rex CPU % | 5.1 | 1.6 | -69% |
| cjk | 1 | Rex control KiB/s | 19.3 | 0.6 | -97% |
| cjk | 1 | backend CPU % | 2.1 | 2.1 | +0% |
| cjk | 1 | backend RSS MB | 87 | 97 | +12% |
| cjk | 1 | to page KiB/s | 31.0 | 30.7 | -1% |
| cjk | 1 | viewports/s | 9.3 | 9.2 | -1% |
| cjk | 1 | latency p50 ms | 101 | 52 | -49% |
| cjk | 1 | latency p95 ms | 197 | 151 | -23% |
| cjk | 1 | scroll ms | 2.5 | 1.0 | -61% |
| cjk | 1 | screens match | 1/1 1/1 1/1 | 1/1 1/1 1/1 | |
| fullscreen | 4 | Rex CPU % | 31.9 | 17.1 | -46% |
| fullscreen | 4 | Rex control KiB/s | 227.9 | 3.4 | -98% |
| fullscreen | 4 | backend CPU % | 14.3 | 22.3 | +56% |
| fullscreen | 4 | backend RSS MB | 107 | 130 | +21% |
| fullscreen | 4 | to page KiB/s | 1627.4 | 1651.2 | +1% |
| fullscreen | 4 | viewports/s | 21.2 | 21.3 | +0% |
| fullscreen | 4 | latency p50 ms | 102 | 101 | -1% |
| fullscreen | 4 | latency p95 ms | 197 | 198 | +1% |
| fullscreen | 4 | scroll ms | n/a | n/a |  |
| fullscreen | 4 | screens match | 4/4 4/4 4/4 | 4/4 4/4 4/4 | |
| claude | 4 | Rex CPU % | 10.1 | 3.4 | -66% |
| claude | 4 | Rex control KiB/s | 49.5 | 5.4 | -89% |
| claude | 4 | backend CPU % | 3.4 | 3.5 | +1% |
| claude | 4 | backend RSS MB | 92 | 109 | +18% |
| claude | 4 | to page KiB/s | 60.6 | 60.5 | 0% |
| claude | 4 | viewports/s | 16.3 | 16.1 | -1% |
| claude | 4 | latency p50 ms | 103 | 51 | -50% |
| claude | 4 | latency p95 ms | 198 | 149 | -25% |
| claude | 4 | scroll ms | n/a | n/a |  |
| claude | 4 | screens match | 4/4 4/4 4/4 | 4/4 4/4 4/4 | |
| claude | 16 | Rex CPU % | 24.0 | 9.0 | -63% |
| claude | 16 | Rex control KiB/s | 156.2 | 27.8 | -82% |
| claude | 16 | backend CPU % | 6.7 | 6.5 | -3% |
| claude | 16 | backend RSS MB | 108 | 151 | +40% |
| claude | 16 | to page KiB/s | 228.8 | 227.2 | -1% |
| claude | 16 | viewports/s | 50.5 | 49.5 | -2% |
| claude | 16 | latency p50 ms | 102 | 52 | -49% |
| claude | 16 | latency p95 ms | 197 | 150 | -24% |
| claude | 16 | scroll ms | n/a | n/a |  |
| claude | 16 | screens match | 16/16 16/16 16/16 | 16/16 16/16 16/16 | |
| htop | 16 | Rex CPU % | 28.9 | 6.6 | -77% |
| htop | 16 | Rex control KiB/s | 226.1 | 10.0 | -96% |
| htop | 16 | backend CPU % | 7.8 | 7.5 | -4% |
| htop | 16 | backend RSS MB | 110 | 168 | +52% |
| htop | 16 | to page KiB/s | 661.8 | 661.4 | 0% |
| htop | 16 | viewports/s | 67.9 | 67.0 | -1% |
| htop | 16 | latency p50 ms | 101 | 52 | -49% |
| htop | 16 | latency p95 ms | 197 | 151 | -23% |
| htop | 16 | scroll ms | n/a | n/a |  |
| htop | 16 | screens match | 16/16 16/16 16/16 | 16/16 16/16 16/16 | |
| fullscreen | 16 | Rex CPU % | 85.0 | 47.5 | -44% |
| fullscreen | 16 | Rex control KiB/s | 859.9 | 11.6 | -99% |
| fullscreen | 16 | backend CPU % | 37.4 | 61.5 | +64% |
| fullscreen | 16 | backend RSS MB | 131 | 197 | +50% |
| fullscreen | 16 | to page KiB/s | 6593.4 | 6458.9 | -2% |
| fullscreen | 16 | viewports/s | 70.4 | 68.9 | -2% |
| fullscreen | 16 | latency p50 ms | 104 | 114 | +10% |
| fullscreen | 16 | latency p95 ms | 198 | 202 | +2% |
| fullscreen | 16 | scroll ms | n/a | n/a |  |
| fullscreen | 16 | screens match | 16/16 16/16 16/16 | 16/16 16/16 16/16 | |
| claude | 32 | Rex CPU % | 43.0 | 18.8 | -56% |
| claude | 32 | Rex control KiB/s | 319.0 | 77.2 | -76% |
| claude | 32 | backend CPU % | 10.7 | 9.9 | -8% |
| claude | 32 | backend RSS MB | 118 | 216 | +83% |
| claude | 32 | to page KiB/s | 454.3 | 449.6 | -1% |
| claude | 32 | viewports/s | 96.1 | 94.0 | -2% |
| claude | 32 | latency p50 ms | 121 | 49 | -60% |
| claude | 32 | latency p95 ms | 200 | 146 | -27% |
| claude | 32 | scroll ms | n/a | n/a |  |
| claude | 32 | screens match | 32/32 32/32 32/32 | 32/32 32/32 32/32 | |
| htop | 32 | Rex CPU % | 47.3 | 10.5 | -78% |
| htop | 32 | Rex control KiB/s | 433.1 | 19.4 | -96% |
| htop | 32 | backend CPU % | 12.9 | 10.8 | -16% |
| htop | 32 | backend RSS MB | 122 | 214 | +75% |
| htop | 32 | to page KiB/s | 1318.5 | 1318.0 | 0% |
| htop | 32 | viewports/s | 130.2 | 129.1 | -1% |
| htop | 32 | latency p50 ms | 106 | 58 | -45% |
| htop | 32 | latency p95 ms | 197 | 157 | -20% |
| htop | 32 | scroll ms | n/a | n/a |  |
| htop | 32 | screens match | 32/32 32/32 32/32 | 32/32 32/32 32/32 | |

`main` ran a checkout of eeb8014c (main and these scripts). `branch` ran the working tree on top of it, with the terminal mirror; it records the base commit because it was not yet committed.
