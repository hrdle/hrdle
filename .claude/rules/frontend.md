---
paths:
  - "frontend/**"
---

# Frontend

## Screens

- **There is no desktop layout**: a PC gets the tablet one. `DesktopLayout.tsx`
  is the layout for both, with `variant` `tablet` or `mobile`. Check a UI change
  on both, and on a phone held sideways where a keyboard is involved
- Device-dependent behavior is decided by what the caller passes or by
  `utils/device-type.ts`, never by reading a width inside a component

## Parts and looks

- Build from `components/ui/` and the tokens in `index.css`. Anything a finger
  presses is at least `tap` (44 real pixels) on both sides
- At most one `primary` button per view. A `danger` button has red words, never
  a red face
- A Dialog is only for what cannot be undone, and its button is the verb, never
  "OK". What can be undone is done at once and offered back on a Toast
- Color on a session card says state and nothing else, in the lamp's tones; the
  exceptions are the session's own color and the peer's. A quantity is never
  drawn in a state color
- `data-theme` is the light/dark scheme alone; colors are keyed by
  `data-palette`
- A new per-browser preference that should survive a logout has to be added to
  `KEPT_SETTINGS` (`utils/logout.ts`)
- Media elements send no token: use a ticket (`POST /api/files/ticket`), not a
  blob, which downloads the whole file before the first frame

## Text

- Every user-facing string is an i18n key in both `en.json` and `ja.json`. One
  name per thing: `i18n/terms.ts` is the term table, and its test fails when a
  replaced name comes back. `untranslated.test.ts` counts words written in JSX
  outside `t()`; a count may only go down
- A notice shipped with a release is an entry in `NOTICES` (`utils/notices.ts`)
  plus its title and body in both locales

## Hardware keyboard shortcuts

**Every chord here is listed in `isAppShortcut` (`utils/terminal-filters.ts`),
and adding one to this table without adding it there does not give you a
shortcut.** xterm.js consumes a key it has a binding for and calls
`stopPropagation()`, so the window listener that runs the shortcut never sees
it — the pane gets the control byte instead. Whether xterm binds a chord also
depends on the pane's mode, so trying it once is not evidence: `Ctrl+Shift+Arrow`
reached the window from a Claude Code pane and was swallowed by a plain zsh one.

Which chord means which action is `matchDesktopShortcut`
(`utils/desktop-shortcuts.ts`); `DesktopLayout` only carries each one out. Its
test checks every chord it matches against `isAppShortcut`, so a chord added to
one and not the other fails there rather than silently in a zsh pane.

| Shortcut | Action |
|----------|--------|
| `Ctrl+B` | Open session modal |
| `Ctrl+Shift+B` | Toggle dashboard panel |
| `Ctrl+Shift+E` | Split pane vertically (new pane on the right) |
| `Ctrl+Shift+D` | Split pane horizontally (new pane below) |
| `Ctrl+Shift+X` | Close current pane |
| `Alt+Arrow` | Move focus between panes |
| `Alt+Shift+Arrow` | Move the current pane that way: swap with its neighbour, or with none there, to the edge. Left to the text while something is typed in a chat |
| `Alt+Shift+M` | Open the move sheet for the current pane |
| `Alt+Shift+Z` | Undo the last move |
| `Ctrl+Shift+Arrow` | Resize pane |
| `Ctrl+Shift+=` | Equalize pane sizes |
| `Ctrl/Cmd+1`..`9` | Switch session |
| `Ctrl/Cmd+=` or `+` | Increase font size |
| `Ctrl/Cmd+-` | Decrease font size |
| `Ctrl/Cmd+0` | Reset font size to the new-session size set in Settings (14px unless changed) |
| `Ctrl/Cmd+C` (with selection) | Copy selected text |
| `Ctrl/Cmd+V` | Paste from clipboard |

**`Ctrl+D`, `Ctrl+W` and `Ctrl+Arrow` belong to the pane**, and the app's
versions of those live on the Shift'd chords above. They are EOF, delete-word
and word motion in every shell, and the browser has no other way to send them —
taking them means a REPL cannot be exited from a phone. `Ctrl+D` used to split
a pane and instead exited the shell, closing the pane and, when it was the last
one, the whole workspace.

`Ctrl+Shift+W` is not available for anything: the browser keeps it for closing
its own window and a page cannot preventDefault it. Same for `Ctrl+W` and
`Ctrl+T`.
