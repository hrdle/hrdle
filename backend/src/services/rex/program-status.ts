import { SHELL_NAMES } from '../../utils/shell';
import { agentOfApp, finishedAtOf } from './rex-ids';

/**
 * What a program hrdle has no agent entry for says about itself through
 * OSC 7501. Kept apart from an agent's status on purpose: everything that reads
 * `agentStatus` goes on to assume a transcript, a question reader or a prompt,
 * and none of those exist here.
 */
export interface ProgramStatus {
  /** The name the program gave itself, else its process's. */
  app: string;
  status: 'idle' | 'working' | 'blocked' | 'done';
  /** Epoch ms of the finish; only beside `done`. */
  finishedAt?: number;
}

interface ProgramRecord {
  id?: string;
  state?: string;
  app?: string;
  effective_app?: string;
  updated_at?: string;
  owner?: { pid?: number; name?: string };
}

interface ProgramProcesses {
  foreground?: { pid?: number };
  child?: { name?: string; pid?: number };
  ancestors?: Array<{ pid?: number }>;
}

/** The reporting program's name, or undefined for an agent hrdle knows. */
export function programNameOf(record: ProgramRecord | undefined): string | undefined {
  const app = record?.effective_app ?? record?.app;
  return agentOfApp(app) ? undefined : (app ?? record?.owner?.name);
}

/**
 * The state a pane's unknown program is in, over all of its records: a question
 * anywhere needs the person, work anywhere is still work, and otherwise the
 * program's own record speaks for it.
 *
 * Rex keeps `done` and `error` after the program has exited, so a record counts
 * only while the process that made it runs. A record owned by the pane's own
 * shell cannot be checked that way - the shell outlives every command - and is
 * left out.
 */
export function programStatusOf(records: ProgramRecord[], proc: ProgramProcesses | null): ProgramStatus | undefined {
  const shellPid = SHELL_NAMES.has(proc?.child?.name ?? '') ? proc?.child?.pid : undefined;
  const running = new Set([proc?.foreground, proc?.child, ...(proc?.ancestors ?? [])].map((p) => p?.pid));
  const live = records.filter((r) => {
    const pid = r.owner?.pid;
    return !!pid && pid !== shellPid && running.has(pid) && programNameOf(r);
  });
  const newest = live.sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
  const record =
    newest.find((r) => r.state === 'blocked') ??
    newest.find((r) => r.state === 'working') ??
    newest.find((r) => !r.id) ??
    newest[0];
  const app = programNameOf(record);
  if (!record || !app) return undefined;
  switch (record.state) {
    case 'idle':
    case 'working':
    case 'blocked':
      return { app, status: record.state };
    case 'done':
    case 'error':
      return { app, status: 'done', finishedAt: finishedAtOf('done', record) };
    default:
      return undefined;
  }
}
