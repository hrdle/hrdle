---
paths:
  - "frontend/src/cellwire/**"
  - "frontend/src/components/{Terminal,TerminalBoundary,SelectionOverlay,PaneContainer,DesktopLayout}.tsx"
  - "frontend/src/components/pane-term.ts"
  - "frontend/src/hooks/useMultiplexedTerminal.ts"
  - "frontend/src/services/mux-connection.ts"
  - "frontend/src/utils/{viewport-*,pane-*,terminal-*}.ts"
  - "backend/src/routes/mux/{cell-push,viewport-push}.ts"
  - "shared/{cellwire,cell-grid,split-share}.ts"
---

# Drawing a terminal

```
Browser <--/ws/mux--> hrdle <--rex.control.v1 + per-block rex.data.terminal.v1 (Unix socket)--> Rex <--PTY--> agent
```

- The page is **render-only** (`scrollback: 0`); Rex holds the history. It is
  sent binary cell frames drawn by `cellwire/` (WebGL2). `viewport` text frames
  drawn by xterm.js are the fallback, and both have to keep working
- There is no setting for the renderer. `?renderer=cells|xterm` holds one load
  to either. Narrow a `PaneTerm` with `instanceof CellTerm`, never a cast
- What xterm.js did besides drawing (cell size, key encoding, box drawing,
  minimum contrast) is redone in `cellwire/` and kept to its numbers
- A page may hold only 16 WebGL contexts, so one serves every pane
- WebGPU was measured beside WebGL2 and won nowhere, on a desktop or a tablet
- Sizes come from the server's layout in cells and the boxes are drawn from
  them, not the other way round. `utils/pane-cells.ts` must round as the
  server's `computeRects` does
- A pane's own copy key cannot reach the browser's clipboard (OSC 52 stops at
  the server), which is why `utils/terminal-links.ts` exists. Its joining of
  wrapped URLs has to be a heuristic: Claude Code hard-wraps its own output and
  leaves no wrap flag. Strip the trailing `\r` before asking whether a row is
  full
