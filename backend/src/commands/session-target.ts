/**
 * "Which session am I?" - session resolution for CLI commands an agent runs
 * from inside its own pane (`hrdle glasses`, `hrdle stt-prompt`).
 *
 * The block first: the id Rex gave the shell, else the /proc ppid ancestry
 * matched against each block's foreground pid. Both stay true when the block
 * is moved to another session, where a directory does not - the session it
 * left often has another block in the same one. The cwd is for a command run
 * outside any block; failing all of it, the caller has to pass `--session`.
 */

import { readFileSync } from 'node:fs';
import { localAuthHeaders, localUnauthorizedMessage } from './local-auth';

export interface SessionPane {
  blockId: string;
  isActive?: boolean;
  pid?: number;
}

export interface SessionEntry {
  id: string;
  title?: string;
  currentPath?: string;
  sttPrompt?: string;
  blocks?: SessionPane[];
}

export interface ResolvedTarget {
  sessionId: string;
  blockId?: string;
}

/**
 * Sessions from the server on `port`: the list, `null` when it does not
 * answer, or `'unauthorized'` when it answers but refuses us.
 */
export async function fetchSessions(port: number): Promise<SessionEntry[] | null | 'unauthorized'> {
  try {
    // `?local=1`: this host's own sessions. The default list carries the
    // peers' as well (for the glasses), but the question here is which session
    // this pane belongs to, and that is always one of this host's. Matched
    // against the merged list, another host's session in the same directory
    // breaks the uniqueness check and its pids join the ancestry match.
    const res = await fetch(`https://localhost:${port}/api/sessions?local=1`, {
      headers: await localAuthHeaders(),
    });
    if (res.status === 401) return 'unauthorized';
    if (!res.ok) return null;
    const json = (await res.json()) as { sessions?: SessionEntry[] };
    return json.sessions ?? null;
  } catch {
    return null;
  }
}

/**
 * Walk /proc up from our parent, collecting ancestor pids. The CLI runs as a
 * grandchild of the pane's foreground agent (agent → bash → hrdle), so the
 * agent's pid — reported as BlockInfo.pid — always appears in this set.
 */
export function ancestorPids(fromPid: number = process.ppid): Set<number> {
  const seen = new Set<number>();
  let pid = fromPid;
  for (let i = 0; i < 64 && pid > 1; i++) {
    if (seen.has(pid)) break;
    seen.add(pid);
    let stat: string;
    try {
      stat = readFileSync(`/proc/${pid}/stat`, 'utf-8');
    } catch {
      break;
    }
    // "pid (comm) state ppid …" — comm may contain spaces/parens, so parse
    // after the last ')'. Fields after it: state ppid pgrp …
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ppid = Number.parseInt(rest[1], 10);
    if (!Number.isFinite(ppid)) break;
    pid = ppid;
  }
  return seen;
}

function pickActivePane(session: SessionEntry): SessionPane | undefined {
  return session.blocks?.find((p) => p.isActive) ?? session.blocks?.[0];
}

/** Pure resolution against a fetched session list (exported for tests). */
export function resolveSessionTarget(
  sessions: SessionEntry[],
  cwd: string,
  ancestors: Set<number>,
  ownBlock?: string,
): { target: ResolvedTarget } | { error: string } {
  // 1. The block we run in, by its id
  const home = ownBlock ? sessions.find((s) => s.blocks?.some((p) => p.blockId === ownBlock)) : undefined;
  if (home) return { target: { sessionId: home.id, blockId: ownBlock } };

  // 2. The block whose foreground process is our ancestor
  const byPid = sessions
    .map((s) => ({ s, pane: s.blocks?.find((p) => p.pid !== undefined && ancestors.has(p.pid)) }))
    .filter((m): m is { s: SessionEntry; pane: SessionPane } => !!m.pane);
  if (byPid.length === 1) {
    return { target: { sessionId: byPid[0].s.id, blockId: byPid[0].pane.blockId } };
  }

  // 3. cwd exact match
  const exact = sessions.filter((s) => s.currentPath && cwd === s.currentPath);
  if (exact.length === 1) {
    return { target: { sessionId: exact[0].id, blockId: pickActivePane(exact[0])?.blockId } };
  }

  // 4. cwd prefix match (the Bash tool cd'ed into a subdirectory)
  if (exact.length === 0) {
    const prefix = sessions.filter((s) => s.currentPath && cwd.startsWith(`${s.currentPath}/`));
    if (prefix.length === 1) {
      return { target: { sessionId: prefix[0].id, blockId: pickActivePane(prefix[0])?.blockId } };
    }
    if (prefix.length > 1) {
      // Deepest directory wins (a nested project is more specific than its parent).
      prefix.sort((a, b) => (b.currentPath?.length ?? 0) - (a.currentPath?.length ?? 0));
      if (prefix[0].currentPath !== prefix[1].currentPath) {
        return { target: { sessionId: prefix[0].id, blockId: pickActivePane(prefix[0])?.blockId } };
      }
    }
  }

  return {
    error:
      'Cannot identify the session (more than one session on the same cwd?). Pass `--session <id>`',
  };
}

/**
 * Which session we are running in, resolved against the first server that
 * answers. Production and dev share one herdr, so the workspace set is the same
 * either way. The session list comes back with the target because a caller that
 * wants to *read* the session's own settings already has them here.
 */
export async function resolveOwnSession(
  ports: number[],
): Promise<{ target: ResolvedTarget; sessions: SessionEntry[]; port: number } | { error: string }> {
  let sessions: SessionEntry[] | null = null;
  let port: number | undefined;
  let refused = false;
  for (const candidate of ports) {
    const answer = await fetchSessions(candidate);
    if (answer === 'unauthorized') {
      refused = true;
      continue;
    }
    if (answer) {
      sessions = answer;
      port = candidate;
      break;
    }
  }
  if (!sessions || port === undefined) {
    return {
      error: refused
        ? `${localUnauthorizedMessage()}. Pass \`--session <id>\``
        : 'Cannot fetch the session list (is the server running?). Pass `--session <id>`',
    };
  }
  const resolved = resolveSessionTarget(sessions, process.cwd(), ancestorPids(), process.env.REX_BLOCK);
  if ('error' in resolved) return resolved;
  return { target: resolved.target, sessions, port };
}
