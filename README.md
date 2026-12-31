# Hrdle

[日本語](README.ja.md) | English

**Answer the coding agents running in your Rex sessions — from Even G2 glasses or your phone, over your own tailnet.**

Hrdle runs Claude Code, Codex, Grok, OpenCode, pi, Hermes, Sakana Code and Antigravity CLI on a machine of
yours — headless is fine — and puts the controls on your phone, your tablet and EVEN
Realities G2 glasses. The Claude app's Remote Control is for Claude Code, and the ChatGPT
app's is for Codex. Hrdle puts every one of these agents running in Rex in one list, and
starts new ones from there.

Your devices reach the server over [Tailscale](https://tailscale.com/). Some things do go
outside your tailnet: speech, if you choose Groq or another outside server to transcribe it; browser push
notifications, encrypted, through the browser vendor's push service; and the address of
your server, which the G2 widget sends to a
[redirector](https://github.com/hrdle/hrdle-relay) that never sees the content. Even AI is
Even Realities' own service, and the agents talk to their model providers as usual.

Only Claude Code, the agent Hrdle is used with day to day, is tested. Codex, Grok,
OpenCode, pi, Hermes, Sakana Code and Antigravity CLI are implemented against their CLIs but untested: expect rough
edges with them.

https://github.com/user-attachments/assets/1da7606f-c106-4308-8833-12b3a838236d

The Even G2 widget, Even AI giving the main session its orders, a 3D racing game built as a space, and sessions that survive a Rex restart, shown in the Rex app on a Mac and on a Linux server (55s). [日本語版](https://github.com/user-attachments/assets/68379be3-61b3-4aa6-94a1-8d37c8a06ebd)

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
- **Hands-free on the G2** — read the conversation, answer by voice or ring, get one-line notes from the agent itself. Speech is transcribed through Groq with your own key, through a server you choose, or on your own machine with Haas (Japanese only, Linux only).
- **On the G2's dashboard, and in Even AI** — a widget shows who is waiting on you and the main's latest reply, without opening the app (Even App 2.5 or later). And Even AI's custom agent can be your main, the Claude Code session Hrdle keeps first in the list: ask Even AI, and it answers from your own machine. The URL and token to enter are in Settings and at the end of the glasses setup guide.
- **Several machines, one list** — servers on your tailnet are discovered and merged: sessions, history and usage together.
- **Files, history, usage** — fix a file the agent touched, search and resume past sessions, and see your usage against its limits.

## Hrdle and Even Terminal

Even Realities have their own bridge from the G2 to a coding agent,
[Even Terminal](https://www.npmjs.com/package/@evenrealities/even-terminal)
(`npm install -g @evenrealities/even-terminal`, Node 22.19+). It runs on your computer,
pairs with the Even app by QR code, and runs the agent itself: Claude through the Agent
SDK, picking a saved session from its list, or in a terminal started with
`even-terminal claude`. Away from home it is reached over Tailscale, through a public
tunnel (`--expose`), or through Even Realities' cloud (`--cloud`), which needs neither.

Where Hrdle is different:

- **The session you already have running.** Hrdle drives the Rex session itself, so
  the desk, the phone and the glasses are on one live process. Picking up a session that
  is still running in another terminal from its saved transcript puts a second process on
  the same conversation.
- **Many sessions at once.** One list of who is waiting on you, on the phone and in a
  widget on the G2's dashboard, across several machines.
- **Even AI as a way in.** Even AI's custom agent is answered by your main workspace.
- **No relay for your sessions.** Where `--cloud` connects through Even Realities' cloud,
  the phone and the glasses reach your Hrdle server over Tailscale, with no relay service
  and no public tunnel to set up. Speech goes to your server, which sends it on to Groq with your own
  key or, with Haas (Japanese only, Linux only), transcribes it there.

Where Even Terminal is simpler: it is one install from the people who make the glasses,
needs neither Rex nor Tailscale even away from home, and runs agents Hrdle has no support for (Cursor,
OpenClaw). Hrdle needs both, and its glasses app reaches you through EVEN Hub's store
review, so a fix there can take days.

## When something else fits better

| If you | Look at |
|---|---|
| Use only Claude Code, and want no VPN | [Claude Code Remote Control](https://code.claude.com/docs/en/remote-control). Leave `claude remote-control` running in a folder and start sessions there from the Claude app. Needs a paid Claude plan; while connected, the transcript is stored on Anthropic's servers |
| Use only Codex, on a Mac or Windows | [Codex in the ChatGPT app](https://developers.openai.com/codex/remote-connections). Starts chats, approves commands and shows diffs from the phone |
| Want a native phone app for Rex, tmux or Herdr | [Moshi](https://getmoshi.app/docs/rex), on iOS and Android, with approvals from the lock screen. The chat view and unlimited approvals are [paid](https://getmoshi.app/pricing) |
| Want Rex itself on a Mac, iPhone or iPad | [Rex's own app](https://www.superlogical.com/rex/). It already sorts sessions into working, waiting on you and done, and notifies you |
| Have a G2 and want a single install | [Even Terminal](https://www.npmjs.com/package/@evenrealities/even-terminal), compared above |
| Do not use Rex, and want several agents in desktop and phone apps | [T3 Code](https://github.com/pingdotgg/t3code) or [Paseo](https://github.com/getpaseo/paseo), both open source |

## Install

Needs [Tailscale](https://tailscale.com/) (run `sudo tailscale set --operator=$USER` once),
[Rex](https://www.superlogical.com/rex/), and at least one agent. On Linux the installer
adds Rex if it is missing; on a Mac, install the Rex app first. Then:

```bash
curl -fsSL https://raw.githubusercontent.com/hrdle/hrdle/main/install.sh | bash
```

It registers a service that restarts and updates itself, and prints the URL to open. Add a password with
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
```

Run `hrdle --help` for the rest.

If a browser keeps showing an old version after an update, open `/clear-cache` on your server.

## Development

```bash
bun install
bun run dev      # http://localhost:5174
bun run test
bun run lint
```

Bun, Hono and React, on top of Rex's control API. The full map of services, routes and
components is [`architecture.html`](https://raw.githack.com/hrdle/hrdle/main/architecture.html).
The glasses app is in [`glasses/`](glasses/README.md).

## License

MIT
