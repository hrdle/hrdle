import { describeTurn, notify } from '../routes/notify';
import { HermesTurnWatcher } from './hermes-turn-watcher';

/**
 * The server's one Hermes watcher, delivering a finished turn as the `Stop`
 * hook body every other agent sends, handed to `/api/notify` in-process. The
 * line a transcript would have produced is built here, since there is no
 * transcript file for the route to read.
 */
export const hermesTurnWatcher = new HermesTurnWatcher((turn) => {
  void Promise.resolve(
    notify.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hook_event_name: 'Stop',
        session_id: turn.sessionId,
        cwd: turn.cwd,
        agent: 'hermes',
        turn_summary: describeTurn(turn.tools, turn.text),
      }),
    }),
  ).catch((error: unknown) => console.warn('[hermes-watcher] notify failed:', error));
});
