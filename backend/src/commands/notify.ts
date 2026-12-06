/**
 * hrdle notify - kept only so a hook that still names it does not fail every
 * turn. On Rex the agents report their own state and the notification comes
 * from that; the server takes these hooks out of the agents' configs on start.
 * It reads the hook's JSON so the agent's write never blocks, and does nothing.
 *
 * Delete this file and its CLI verb one week after the release that switches
 * to Rex, with notify-hook-cleanup.ts.
 */
export async function sendNotify(_port: number): Promise<void> {
  try {
    for await (const _ of Bun.stdin.stream()) {
      // drained
    }
  } catch {}
}
