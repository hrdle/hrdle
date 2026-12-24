---
paths:
  - "README*.md"
  - "docs/**"
  - "glasses/app.json"
  - "glasses/README.md"
  - "frontend/public/**"
---

# Describing the product

## What Hrdle is next to

Written down because it is easy to get wrong by assuming rather than looking.
Anyone about to describe this product
— a README, a store listing, the setup guide — should read this first.

The agents are not the competition. Claude Code, Codex, Grok, OpenCode and pi are the
things being run. The competition is:

| | What it is | Where it wins |
|---|---|---|
| **Even Terminal** (`@evenrealities/even-terminal`, "Terminal Mode") | Even Realities' own. Spawns **one** agent, renders it to the G2, turns R1 gestures into keystrokes. QR pairing, Tailscale recommended. macOS/Linux/Windows | One agent on your glasses. One `npm install -g`, no Rex. Made by the people who made the glasses. Its own readme: "a renderer + input bridge, not a runtime" |
| **cmux** (cmux.com) | Native macOS terminal for running agents in parallel: tabs, split panes, embedded browser, socket API — **and an iPhone app that mirrors the terminals** | Sitting at a Mac, watching several agents. Also does remote (SSH, attach to tmux) |
| **Rex on its own** | Everything Hrdle knows about sessions: panes, each agent's state, resume | At a computer, in Rex's own app. No extra layer to install |

So three things that read like differentiators are **not**:

- *"Sessions are yours to control"* — that is Rex's, and a Hrdle session **is**
  a Rex session
- *"See your agents on your glasses"* — Even ship that themselves
- *"Reach it from your phone"* — cmux has an iPhone app

What is left, and is true: **you need never open a computer again.** Not to watch
a session — to *start* one. `even-terminal` spawns its agent in the directory it
was launched from, so the work begins at that keyboard; cmux is a window onto the
Mac you are at. Both watch work begun at a desk. Hrdle starts it without one: a
new session from the phone (name, directory, agent, machine — the create modal in
`WorkspaceList.tsx`), spoken instructions, answers from the glasses. Several
sessions, across several machines.

Voice is the main input, not an extra. The ring wins only when the agent has
already narrowed the answer to two — which makes a Groq key part of setup rather
than an optional afterthought.

## The icon

`frontend/public/favicon.svg` is the source of truth for its geometry, and its
own comment says what it is: *a scanner mid-sweep. 11 segments / lamp at 0.33
(left of center) / band folded by S*0.028*. A Knight Industries nose. The still
mark is one frame of something moving, which is why an animated version sweeps
rather than pulses.

Port those numbers; do not redraw it by eye. `src/brand.ts` in [hrdle/hrdle-setup](https://github.com/hrdle/hrdle-setup) computes
every lamp from that geometry and was checked against the source — all seven red
lamps and all three white cores agree to within 0.007 units of 512. Each lamp
carries its source opacity as an SVG presentation attribute so a stopped
animation falls back to the artwork as drawn rather than to something flat.
