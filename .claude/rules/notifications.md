---
paths:
  - "backend/src/routes/{notify,push}.ts"
  - "backend/src/services/{push,glasses-relay,indicator-override}.ts"
  - "backend/src/services/rex/rex-turn-notify.ts"
  - "frontend/src/utils/{hookNotification,webPush,notificationNavigation}.ts"
---

# Notifications

A response finished, or an agent waiting on a question, reaches the browser as
an OS notification. Nothing is installed in any agent for it: every agent,
and any other program that chooses to, reports its own state to Rex (OSC 7501), and `RexTurnNotify` turns a pane going
to `done` into a `Stop` and one going to `blocked` into the
`PostToolUse`/`AskUserQuestion` that marks a question, posted to `/api/notify`
in-process with the agent's own one-line summary as the text.

- Only OpenCode's `idle` after `working` is a finished turn, because it reports
  `idle` where every other agent reports `done`. Every other agent's `idle`
  after `working` is a turn the person stopped, and is not notified
- A report is held a second for the summary that follows it as a second
  record. One followed within that second by another state is not notified
- A question replaced by one with other words, with no other state between
  them, is notified again. The same words again are not, and a question whose
  words come after it was announced is still one question
- Rex does not resend events sent while the connection was down, so once it is
  back each block already seen is read once and a change is notified as if
  reported. A block not seen before is left alone: what it stood on is
  unknown, and a guess would announce every finished pane at once

```
Rex block status (done / blocked) -> RexTurnNotify -> POST /api/notify (in-process) -> WebSocket broadcast -> browser Notification API
                                                                                     \-> while the glasses are up: a relay info item -> the G2 screen
```

While the glasses app is present (a subscriber of `subscribe-glasses-relay`), a
notification goes to the G2 rather than the browser. `/api/notify` resolves the
session/pane from the event's `session_id` (the agent session id) or its `cwd`
(`resolveHookTarget`) and creates an `info` relay item with a 90-second TTL
(`postHookRelay`). `hook-event` carries `deliveredToGlasses: true` only when an
item actually landed, and the frontend skips `fireHookNotification` only when
that flag is set. With no glasses, an unresolvable session or a rate limit, the
flag stays down and the browser notification goes out as before (a duplicate
notification beats a lost one). Indicator updates always run regardless of the
flag.

While a pane is `blocked` and a waiting item exists, no event-derived info is
created (it would only say the same thing twice). Conversely, if the event
arrived first, the derived info (`source: 'auto'`) is removed once the waiting
item appears. An agent's own `hrdle glasses` note (`source: 'agent'`) is
unrelated and stays.

`/api/notify` still accepts a hook body posted from outside (unauthenticated,
normalizing Grok's camelCase shape in `normalizeHookBody`),
but nothing hrdle installs posts to it any more.

- Allow notification permission in the browser on first visit
- Several WebSocket connections still produce one notification, thanks to the
  debounce
- The glasses only show notifications from the one Hrdle they are connected to,
  so `deliveredToGlasses` is set only by the server where the event happened. A
  peer's notification appears in the browser as before unless glasses are
  connected to that peer
