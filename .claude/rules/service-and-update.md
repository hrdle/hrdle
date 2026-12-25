---
paths:
  - "backend/src/commands/**"
  - "backend/src/services/{hrdle-update,launchd-update-job,rex-readiness,system-metrics}.ts"
  - "backend/src/services/rex/{rex-update,rex-version,notify-hook-cleanup,unit-herdr-cleanup}.ts"
  - "install.sh"
---

# The CLI, the service and updates

- A release line is the minor while the major is 0 (`0.3.x`), else the major.
  `hrdle update --auto` installs the newest release on the running line and never
  crosses into the next; the dashboard says when a manual update is waiting.
  That is the switch for a release that cannot be taken unattended
- The release workflow marks a release latest only when its tag is the highest,
  because `install.sh` installs latest
- Tailscale must be running, for HTTPS certificates, with
  `sudo tailscale set --operator=$USER` run once. On macOS the App Store version
  lacks the CLI; use `brew install tailscale`
- hrdle starts no Rex server and exits when there is none. `hrdle setup` installs
  the agent integrations, and prints Rex's installer rather than running a script
  from the internet
- macOS: launchd keeps a code requirement for each job's program from when it was
  registered, so a job whose binary was replaced is refused (`Unable to get
  updated LWCR`, exit 78) with nothing in its log. `/` is the sealed system
  volume; measure the Data volume
- The binary is compiled ahead of time, which works only on the platform it is
  for, and there it differs from `bun run`: built-in objects cannot be patched,
  and `import()` or `new Worker()` of a file outside the build fails
- `install.sh` cannot read `identity.json` and mirrors it, as does
  `src/identity.ts` in hrdle-setup

## Migration from herdr

`migrate-rex`, `cleanup-herdr`, `herdr-paths.ts`, `notify-hook-cleanup.ts`,
`unit-herdr-cleanup.ts` and `hermes-passthrough.ts` are migration code, deleted a
month after 0.4.0. A server run from source must not run the cleanups: a dev
server would take hooks away from an installed one.
