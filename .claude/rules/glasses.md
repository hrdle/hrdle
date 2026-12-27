---
paths:
  - "glasses/**"
  - "backend/src/services/{glasses-*,even-agent,phone-location,discovery}.ts"
  - "backend/src/routes/{glasses,glasses-relay,even-agent,location}.ts"
  - "backend/src/routes/mux/glasses-screen.ts"
  - "backend/src/commands/{glasses,address,location}.ts"
  - "shared/board-groups.ts"
---

# The glasses app

## What the phone app's WebView will not do

Measured on device, against an Android 16 phone with the app holding camera
permission at the OS level. The WebView is
**flutter_inappwebview** (it announces itself in `globalThis`), and it refuses
web content three ways:

| Asked for | What happens |
|---|---|
| `getUserMedia` | `NotAllowedError` while `permissions.query` still reads `prompt` — denied *without being asked*, which is what an unimplemented `onPermissionRequest` looks like |
| `<input type=file capture>` | `click()` returns, nothing opens, and 15s later the page has not even been backgrounded. No `change`, no `cancel`. `onShowFileChooser` unimplemented |
| `clipboard.readText()` | `NotAllowedError: Read permission denied` |

All three are the host app's unimplemented callbacks. Nothing on this side fixes
them, and `camera` in `app.json` does not help: it grants the SDK's
`captureImageFromCamera()`, not the WebView. Reinstalling the plugin changed
nothing, which is what ruled out "the permission was never granted".

So **the setup screen asks for a short address instead of scanning anything**
(`resolve-host.ts` → `services/discovery.ts`). What the WebView does do is
accept typing, so the job was making the typing short: nine characters rather
than forty-three.

**There is no QR scanner, and writing one back is not the fix.** Code with no
route to it costs more than the day the host might implement
`onPermissionRequest` is worth: modules, a jsQR dependency, blocks of translated
strings and — the expensive part — a story told across the app, the setup site
and the installer about a code that nothing can read. `hrdle address` prints two
lines of text instead of drawing anything (`hrdle qr` is accepted as an alias).

A decoder (BarcodeDetector first, then jsQR over the full frame, a centre crop
and native resolution — a 150px code in a 4000x3000 photo reads from the crop
and fails everything else) and `camera-probe.ts`, the screen that produced the
table above, are in the git history. If the platform ever changes, recover that
commit before re-testing any of this rather than starting the investigation
over.

## What `app.json` asks for

Two permissions, and the list is derived from the SDK calls rather than from
what the app looks like it might want:

| | Why |
|---|---|
| `network` | Every request to the server, and the guide iframe |
| `g2-microphone` | `audioControl(true, AudioInputSource.Glasses)` in `display.ts` |

**`camera` is not one of them, and declaring it buys nothing.** It grants the
SDK's `captureImageFromCamera()`, which **nothing in `glasses/src` calls** — web
content reaching for `getUserMedia` or `<input capture>` is reaching for web
APIs the manifest has no say over (the table above). Declaring it asks a user to
grant a camera that cannot then be opened. If the host ever implements
`onPermissionRequest` and a scanner is wired up again, it still will not be
needed; `captureImageFromCamera()` would be.

The valid names are fixed by the packer, not by us —
`["g2-microphone", "phone-microphone", "album", "location", "network", "camera"]`
in `evenhub-cli`'s schema, each with a `desc` of 1 to 300 characters. `desc` is
shown to the user when the permission is asked for, so it is prose for an
audience that is not us: same rule as the changelog.

## The simulator

**The simulator is part of the implementation, not a bonus. Fixing only the
device does not count as done.**

The browser simulator in `src/debug-ui.ts` goes through the same
`GlassesController` **and the same `updateDisplay()`** the device does: it
supplies a bridge that records containers rather than sending them to a host,
and the canvas paints what that bridge holds. So the rebuild-vs-upgrade
decision, the skip-if-unchanged record, which container id a string is addressed
to, and every container's geometry are decided once, in `display.ts`, for both.

A second implementation of where those strings go - the simulator laying the
screen out itself from `screenText()` - is what produces the divergences that
cost real debugging time: character widths off by one, paging repeating the
previous line on the device only, tofu on the device only, a recap missing in
the simulator only, a notice strip 36px from where the device drew it.

What is still **not** shared is the glyphs themselves: this window draws with a
browser font at the firmware's own advances, so a character the panel has no
glyph for can still appear here. `stripUnrenderable()` catches those it can
measure. So the order remains **check on the simulator, release, check on the
device**, and the simulator alone is never the finish line.

While implementing:

- When you add a platform capability, **implement it on both the device
  (`main.ts`) and the simulator (`debug-ui.ts`)**. The shared surface is
  `GlassesPlatform` in `controller.ts`. Doing one side is how you manufacture a
  symptom that only reproduces on the device
- Wording belongs in `screenText()` and layout in the `build*()` container
  definitions, both in `display.ts`. Written straight into a renderer, they
  appear on one side only - and a position recomputed in `debug-ui.ts` is a copy
  of one in `display.ts` that will drift without either side noticing
- To show a symbol, add a substitute to `SUBSTITUTES` in `metrics.ts` (preserving
  the meaning, as a check mark becomes a circle). Anything without one is dropped
  by `stripUnrenderable()`, which also runs in the simulator
- localStorage goes through `storage.ts` (keys derive from `storagePrefix` in
  `identity.json`, and older keys are consulted only when reading). The product
  name, port and repository come through `define` in `vite.config.ts` - no
  literals in `glasses/src`

The simulator:

```
https://<host>:5924/glasses          # served by production
https://<host>:5924/glasses?player   # screen-mirror recording replay player
https://<host>:5924/glasses?widget   # dashboard widget emulator (Card and Expanded)
bun run --filter glasses dev         # vite dev -> :8391
```

The widget emulator draws both views from `glasses/widget/layout.json` and the
manifest's `responseMap` / `bindings`, filled from the server's live endpoint, the
manifest sample, or JSON edited on the page, and reports each container's clipped
lines and bytes against the 512 cap. The official simulator cannot show a widget
at all. Its wrapping is the panel's (`splitLines`) at the widget's 28px line, a
reading of the documented rules rather than the Even app's renderer, so the
device still has the last word.

The replay player is its own page on purpose — its first version lived in the
simulator's side panel, a whole screen away from the panel it was driving. It
shares the simulator's canvas painter (`panel-paint.ts`), so a replayed frame
wraps and clamps exactly as the wearer saw it.

`?hub=<url>` points at another server and `?bg=<image URL>` replaces the
background. **The microphone is real** - it calls `getUserMedia` and hits
`/api/glasses/stt` (Groq) for real, so verifying speech recognition needs no
glasses. Typing into the "STT result" field short-circuits the transcription.

There are three ways to capture the screen and **they show different things**, so
pick deliberately rather than settling for one:

| How | What it tells you |
|---|---|
| **"Copy screen"** (framed text) | Wrapping, line count, clipped characters. Diffable, pasteable into an issue, cheap |
| **`agent-browser screenshot "#lens" <path>`** | Reflections, how it sits against the background, real legibility. **Text cannot answer this in principle** |
| **The "Save PNG" button** | **For submitting to the EVEN Hub store**. A transparent PNG with no background (576x288) |

The second exists because the G2 is a see-through display. Green text over a
bright wall or a screen becomes unreadable, and text-only capture can only ever
tell you it was drawn.

The third has a different purpose. **The EVEN Hub store listing brings its own
background**: choosing an Environment (Home / Office / Store / Cafe) composites
our drawing onto a photo of that room. A submitted image must therefore be the
drawing and nothing else, which rules out `screenshot "#lens"` - it bakes in the
simulator's background. `#g2-canvas` is already 576x288 with a transparent
background and lit pixels in green across 16 alpha levels, so the button saves
rather than converts. The file name carries the mode
(`hrdle-glasses-conversation-....png`).

To use the microphone headlessly, substitute `getUserMedia` (without it
`startMicCapture` fails and the screen jumps straight to "(nothing was
recognized)"):

```js
navigator.mediaDevices.getUserMedia = async () => {
  const ctx = new AudioContext(); const dest = ctx.createMediaStreamDestination();
  const osc = ctx.createOscillator(); osc.connect(dest); osc.start(); return dest.stream;
};
```

A change confined to the server (`backend/`) needs no ehpk rebuild - STT and
relay behavior live there. Building and uploading to EVEN Hub is the
`/glasses-upload` skill.

## Put the behavior on the server, not in the app

An app change costs a build and a store review, so **anything that could differ
between agents, or change when one of them redraws something, belongs on the
server and travels on the item**. The app is left with the parts only it can
know - what is on its screen, what the wearer just did, whether someone is
mid-utterance.

This has been paid for more than once. `present` moved the "does this deserve
the screen" rule out of the app after a question sat behind a banner for ten
minutes. `choiceKeys` moved "which key answers this row" out after grok turned
out to write its own, and now carries the arrow walk that reaches claude's
multi-select text field. `choiceFieldRows` says which rows are a field rather
than letting the app infer it from a label's shape. And `present` earned its
keep a second time: a wearer opening the app was handed fifteen questions in
twenty-five seconds, because the app takes the queue one at a time and each
dismissal reveals the next - demoting a *backlog* to `banner` in the snapshot
stopped it without an ehpk, and the questions stayed in the list, which counts
them already.

**An item an agent posted expires; an item a pane's blocked epoch owns does
not.** The epoch is what ends the second kind, and a pane blocked for a week is
still blocked - expiring it would only have the next snapshot synthesize it
again. The first kind has nothing to end it, which is how a question from six
days ago was still asking.

When a fix seems to need app logic, look for the version of it that is a field
on `GlassesRelayItem` and a reader on this side. Reach for an ehpk rebuild only
for what is genuinely about the screen or the gesture - and when one is
unavoidable, spend it on making the *next* one unnecessary.

## The glasses' battery

Measured on one G2: about 1% an hour with the app closed, 8% with it open, dark
and writing nothing, 12% in everyday use. So **a dark panel saves little and
closing the app saves most**, and each BLE write costs on top. Nothing animates
on the panel for that reason.

Closing without the host's dialogue (`shutDownPageContainer(0)`) from the root
page is grounds for rejection in the Even Hub review, so the idle exit is off by
default.

## Text on the G2

What the G2 itself draws stays English: Japanese is full-width, so the line
widths in `metrics.ts` and the seven-line clamp would all have to be re-reckoned.
`glasses/src/i18n.ts` covers the settings panel and errors only, and `t()` falls
back to English, so a missing key shows as one sentence in the wrong language.

## Server side

- **Discovery is plaintext on purpose** (`GET /whoami` on `port + 1`): the
  certificate is for the FQDN, so reaching the machine by IP fails TLS, and
  `fetch` has no way past that. It answers with the name and version only
- **The Even AI token is a prompt to Claude Code as the owner.** Never expose
  this port through Tailscale Funnel or a tunnel: that publishes the whole API.
  The Even app gives up after about 300 seconds and can send one utterance twice
  milliseconds apart; its protocol was read off the app, not documented.
  The lens was measured showing a 14KB reply whole, so replies are not shortened
- **The dashboard widget** is declarative, with no expressions and no measuring,
  so grouping, truncation and the 512-byte cap are decided on the server. The
  packer takes one absolute URL for every install, hence the relay
  ([hrdle/hrdle-relay](https://github.com/hrdle/hrdle-relay)), which redirects
  to the server named in `u`. The app sends no `Authorization`
- **The phone's location** is one fix in memory, taken only when asked. No
  history, no file, and no coordinate in a log
- Only the app can read the glasses' battery, and the SDK fills an absent field
  with zero

## Where the setup wizard lives

**Not in this repository.** It is [hrdle/hrdle-setup](https://github.com/hrdle/hrdle-setup),
served from Cloudflare Workers, and the glasses app frames it in an iframe.
Do not "fix the wording" in `glasses/src` — there is none there to fix.

**A push to that repository's `main` is the deploy** — Cloudflare builds and
publishes it, and there is nothing to run afterwards. Its `bun run deploy` is
the other path, for a change that must not be on `main` first, and it needs a
`CLOUDFLARE_API_TOKEN` the automatic build does not. Said here because the
change that reaches for it is usually one made *here*: a server response the
guide's mirrored settings panel reads, where the merge over there looks like
half a job and is not.

`phone-ui.ts` is a frame plus answers to three postMessage requests, and the
boundary is not a preference:

- **The store.** `startGlassesMode` reads the server address from the *host's*
  store when the app starts on the G2. Another origin's `localStorage` does not
  exist as far as the glasses are concerned
- **The camera.** The QR scan is `captureImageFromCamera`
- **Every request to the server.** The guide was going to call the API directly —
  the server does answer `Access-Control-Allow-Origin: *`. **Private Network
  Access stops it**: the guide is public-origin, a tailnet address is inside
  CGNAT space, and Chrome refuses that crossing whatever CORS says. Measured:
  from `hrdle-setup.*.workers.dev`, `api.github.com` returns 200 and a `.ts.net`
  host fails to reach the network at all

There is no offline copy of the guide, deliberately: the setup it describes ends
in reaching a server over a tailnet, so a phone with no internet cannot finish it
anyway, and a second copy of seven screens is a second copy to keep correct.

The two repositories' `i18n.ts` files carry the same keys and sentences on
purpose. Change one, change the other. `hrdle-setup/src/identity.ts` mirrors
`identity.json` for the same reason `install.sh` does — it cannot read the file.
