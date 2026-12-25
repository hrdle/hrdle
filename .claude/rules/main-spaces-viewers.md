---
paths:
  - "backend/src/services/main-*.ts"
  - "backend/src/services/main-template/**"
  - "backend/src/services/{spaces,viewers}/**"
  - "backend/src/routes/{main,spaces,viewer-frame}.ts"
  - "frontend/src/components/spaces/**"
  - "frontend/src/components/files/{ExternalViewer,OpenWithMenu}.tsx"
  - "frontend/src/utils/{main-*,space*,workspace-link,sensitive-files,file-viewers}.ts"
  - "scripts/vendor-space-template.ts"
---

# The main, spaces and viewers

- **The main is a folder** (default `~/main`), not a session id: its session is
  found by cwd, and the stored id is a hint. The folder must lie strictly inside
  home, because `.claude/rules` in home itself would apply to every session
- **What the main is told is not in this repository.** It lives in
  [hrdle/space-template](https://github.com/hrdle/space-template), taken by tag,
  with a bundled fallback in `services/main-template/bundle/`. Change it there,
  then refresh the bundle with `bun scripts/vendor-space-template.ts <checkout>`.
  `HRDLE_SPACE_TEMPLATE_DIR` points a dev server at a checkout. Raise
  `TEMPLATE_RUNTIME` on both sides only when the contract with a space's code
  changes
- `CLAUDE.md` in the main's folder is written once and is the person's. The
  managed rules and skills are rewritten when they differ
- `HRDLE_MAIN=0` hides the main altogether

## Spaces

- Agent-written code never runs inside hrdle: each space has its own process,
  reached over a Unix socket, with no keys in its environment. It exits when its
  stdin closes, because systemd's `KillMode=process` would leave it running
- Packages come from Bun's auto-install, which a `node_modules` folder turns off
- The released binary cannot act as Bun, so it fetches one into the data
  directory when a space is first opened (`space-bun.ts`). Changing
  `.bun-version` means changing the version, sizes and digests pinned there
- Spaces are served from a port of their own, two above the app's (`+1` is
  discovery's), so a space is another origin and cannot read the app's storage
  or token. Framing it at the app's origin under an opaque sandbox was measured
  in Chrome: the space's own `fetch` never carried the login cookie
- A space belongs to the server whose main wrote it. Root-relative links in a
  peer's chat mean the peer

## Viewers

- Static, read-only pages with no server side. The app posts the file into the
  frame; it never reaches the viewer over the network
- **The sandbox guards against accidents, not against a viewer written to
  leak.** Measured in Chromium and not stopped: WebRTC,
  `<link rel=prerender>`, and `postMessage` to other frames on the page. So a
  file that may hold a secret (`utils/sensitive-files.ts`) always opens built-in
- **If viewers ever come from anyone but the main, revisit this premise first**
- `frontend/tests/e2e/responsive/external-viewer.spec.ts` needs the full
  Chromium build: the headless shell has no NoStatePrefetch
