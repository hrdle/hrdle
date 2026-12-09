# Hrdle

[日本語](README.ja.md) | English

**Start your coding agents from your phone. Answer them from your glasses.**

Hrdle runs Claude Code, Codex, Grok, Kimi, OpenCode, pi and Hermes on a machine of
yours — headless is fine — and puts the controls on your phone, your tablet and EVEN
Realities G2 glasses. Other tools let you watch work you began at a desk. Hrdle lets you
begin it without one.

Only Claude Code and Hermes are verified end to end. Codex, Grok, Kimi, OpenCode and pi
are implemented against their CLIs but have not been verified yet.

> **Moving to Rex.** Hrdle is preparing to replace [herdr](https://herdr.dev/), the
> terminal multiplexer it runs agents in, with Rex. Until the switch it still runs on
> herdr, and the install below sets herdr up. Existing installs will be told before
> anything changes.

![Hrdle demo — a session started from the phone, a question answered with a tap, a file fixed in place, and a spoken reply from the G2 glasses reaching the agent](docs/demo.gif)

Full video: [34s](https://github.com/hrdle/hrdle/releases/download/v0.3.238/hrdle-promo-short-en.mp4) · [53s](https://github.com/hrdle/hrdle/releases/download/v0.3.238/hrdle-promo-full-en.mp4) — [日本語](https://github.com/hrdle/hrdle/releases/download/v0.3.238/hrdle-promo-short-ja.mp4)

<table>
<tr>
<td align="center"><img src="docs/screenshots/phone-question.png" width="220" alt="The chat view on a phone, with the agent's question as a card to tap"><br><sub>Answer its questions with a tap</sub></td>
<td align="center"><img src="docs/screenshots/phone-board.png" width="220" alt="The board: sessions grouped by what each needs from you"><br><sub>See who is waiting on you</sub></td>
<td align="center"><img src="docs/screenshots/glasses-voice.png" width="220" alt="A spoken reply drafted on the G2 display"><br><sub>Reply by voice from the G2</sub></td>
</tr>
</table>

## What you get

- **Start from anywhere** — pick a folder, an agent and a machine on your phone; the agent comes up ready for its first prompt.
- **A chat for every agent** — questions and permission prompts become cards you tap. Send text, images and slash commands; stop it mid-turn. Codex is the exception: its prompts stay in the terminal, without cards.
- **Know who needs you** — sessions grouped into waiting on you, done, working and idle. Notifications reach the phone, or the glasses.
- **Hands-free on the G2** — read the conversation, answer by voice or ring, get one-line notes from the agent itself. Speech is transcribed on your own server.
- **On the G2's dashboard, and in Even AI** — a widget shows who is waiting on you and the main's latest reply, without opening the app (Even App 2.5 or later). And Even AI's custom agent can be your main, the Claude Code workspace Hrdle keeps first in the list: ask Even AI, and it answers from your own machine. The URL and token to enter are in Settings and at the end of the glasses setup guide.
- **Several machines, one list** — servers on your tailnet are discovered and merged: sessions, history and usage together.
- **Files, history, usage** — fix a file the agent touched, search and resume past sessions, and see your usage against its limits.

## Hrdle and Even Terminal

Even Realities have their own bridge from the G2 to a coding agent,
[Even Terminal](https://www.npmjs.com/package/@evenrealities/even-terminal)
(`npm install -g @evenrealities/even-terminal`, Node 22.19+). It runs on your computer,
pairs with the Even app by QR code, and runs the agent itself: Claude through the Agent
SDK, picking a saved session from its list, or in a terminal started with
`even-terminal claude`. Away from home it is reached over Tailscale or a public tunnel.

Where Hrdle is different:

- **The session you already have running.** Hrdle drives the herdr workspace itself, so
  the desk, the phone and the glasses are on one live process. Picking up a session that
  is still running in another terminal from its saved transcript puts a second process on
  the same conversation.
- **Many sessions at once.** One list of who is waiting on you, on the phone and in a
  widget on the G2's dashboard, across several machines.
- **Even AI as a way in.** Even AI's custom agent is answered by your main workspace.
- **Inside your tailnet.** The phone and the glasses reach your server over Tailscale, with
  no public tunnel, and speech is transcribed through your server with your own Groq key.

Where Even Terminal is simpler: it is one install from the people who make the glasses,
needs neither herdr nor Tailscale, and runs agents Hrdle does not (Cursor, OpenClaw,
Antigravity). Hrdle needs both, and its
glasses app reaches you through EVEN Hub's store review, so a fix there can take days.

## Install

Needs [Tailscale](https://tailscale.com/) (run `sudo tailscale set --operator=$USER` once)
and at least one agent. Then:

```bash
curl -fsSL https://raw.githubusercontent.com/hrdle/hrdle/main/install.sh | bash
```

It installs [herdr](https://herdr.dev/) if it is missing, registers a service that
restarts and updates itself, and prints the URL to open. Add a password with
`hrdle setup -P <password>`; without one, anyone on your tailnet can open it.

Using the glasses? [The setup guide](https://hrdle-setup.abe00makoto.workers.dev) takes
about ten minutes, from machine to glasses.

<details>
<summary>Manual install</summary>

Download `hrdle-linux-x64` or `hrdle-macos-arm64` from
[Releases](https://github.com/hrdle/hrdle/releases/latest), make it executable, put it on
your PATH and run `hrdle setup`.

</details>

## Commands

```bash
hrdle                    # Start on port 5924 (-p port, -P password)
hrdle setup / uninstall  # Register / remove the service
hrdle update             # Update to the latest release
hrdle status / restart   # Service status / restart
hrdle address            # This server's address, for the glasses and a browser
hrdle send <target> ...  # Type into a pane, on this or another machine
hrdle peek <target>      # Read a pane
```

Run `hrdle --help` for the rest.

## Development

```bash
bun install
bun run dev      # http://localhost:5174
bun run test
bun run lint
```

Bun, Hono and React, on top of herdr's socket API. The full map of services, routes and
components is [`architecture.html`](https://raw.githack.com/hrdle/hrdle/main/architecture.html).
The glasses app is in [`glasses/`](glasses/README.md).

## License

MIT
