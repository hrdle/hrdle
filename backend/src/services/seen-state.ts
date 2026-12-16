import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFile, ensureDataDir, getDataDir } from '../utils/storage';
import { backend } from './backend';
import type { SessionInfo, SessionPane } from './backend/types';
import { type RexEvent, rexClient } from './rex/rex-client';

/**
 * Which finished panes a person has looked at.
 *
 * Rex keeps an agent's `done` until the program reports something else, and
 * neither focusing the block nor typing in it changes that: the program status
 * specification leaves it to whoever shows the state to decide when it has been
 * seen. So it is decided here, for every device at once, and kept on disk
 * because a restart of this server leaves Rex's record as it was.
 *
 * A mark names the finish by the time Rex stamped on it, which is what tells
 * the one that was seen from the next.
 */

const STORE_FILE = 'seen-state.json';

/**
 * Claude Code reports `done` and then, a second or more later, `done` again
 * with its one-line summary, which moves the stamp of a finish already seen.
 * Only for a block nobody saw working in between: a turn of a few seconds is
 * a finish of its own.
 */
const SAME_FINISH_MS = 60_000;

/** A session Rex fails to describe is missing from one list and back in the
 *  next, so a block's absence alone does not say it is gone. */
const FORGET_AFTER_MS = 24 * 60 * 60 * 1000;

interface SeenMark {
  /** When the finish that was seen happened, by Rex's clock. */
  at: number;
  /** The block has been working or waiting since. */
  worked?: true;
}

type Pane = Pick<SessionPane, 'blockId' | 'finishedAt'>;

export function parseMarks(raw: unknown): Map<string, SeenMark> {
  const out = new Map<string, SeenMark>();
  if (!raw || typeof raw !== 'object') return out;
  for (const [blockId, value] of Object.entries(raw)) {
    const at = (value as { at?: unknown } | null)?.at;
    if (typeof at !== 'number') continue;
    out.set(blockId, (value as { worked?: unknown }).worked === true ? { at, worked: true } : { at });
  }
  return out;
}

export class SeenState {
  private loaded: Map<string, SeenMark> | null = null;
  private saving: Promise<void> = Promise.resolve();
  /** The blocks on a screen someone is at, set by the mux that knows them. */
  viewed: () => ReadonlySet<string> = () => new Set();

  constructor(private readonly filePath: () => string = () => join(getDataDir(), STORE_FILE)) {}

  private get marks(): Map<string, SeenMark> {
    if (!this.loaded) {
      try {
        this.loaded = parseMarks(JSON.parse(readFileSync(this.filePath(), 'utf8')));
      } catch {
        this.loaded = new Map();
      }
    }
    return this.loaded;
  }

  private save(): void {
    this.saving = this.saving
      .then(async () => {
        await ensureDataDir();
        await atomicWriteFile(this.filePath(), JSON.stringify(Object.fromEntries(this.marks)));
      })
      .catch((err: unknown) => console.warn('warning: could not save what has been seen:', err));
  }

  /** Resolves once everything marked so far is on disk. */
  saved(): Promise<void> {
    return this.saving;
  }

  /** Whether the finish this pane stands at has been looked at. */
  isSeen(pane: Pane): boolean {
    const mark = this.marks.get(pane.blockId);
    if (!mark || pane.finishedAt === undefined) return false;
    if (pane.finishedAt <= mark.at) return true;
    return !mark.worked && pane.finishedAt - mark.at <= SAME_FINISH_MS;
  }

  /** The block started on something else, so its next finish is a new one. */
  noteWork(blockId: string): void {
    const mark = this.marks.get(blockId);
    if (!mark || mark.worked) return;
    mark.worked = true;
    this.save();
  }

  /**
   * Mark what these blocks have finished up to `until`; true when that changed
   * anything. `until` is when they were last known to be on screen: a list read
   * after someone left can already hold a finish they were not there for.
   */
  settle(
    sessions: Array<Pick<SessionInfo, 'blocks'>>,
    viewed: ReadonlySet<string> = this.viewed(),
    until: number = Date.now(),
  ): boolean {
    let marked = false;
    const live = new Set<string>();
    for (const pane of sessions.flatMap((s) => s.blocks ?? [])) {
      live.add(pane.blockId);
      if (pane.finishedAt === undefined || pane.finishedAt > until) continue;
      if (!viewed.has(pane.blockId) || this.isSeen(pane)) continue;
      this.marks.set(pane.blockId, { at: pane.finishedAt });
      marked = true;
    }
    let forgot = false;
    for (const [blockId, mark] of this.marks) {
      if (live.has(blockId) || until - mark.at < FORGET_AFTER_MS) continue;
      this.marks.delete(blockId);
      forgot = true;
    }
    if (marked || forgot) this.save();
    return marked;
  }
}

export const seenState = new SeenState();

/** The block an event says is working or waiting, if it says so. */
export function workingBlockOf(ev: RexEvent): string | undefined {
  if (ev.type !== 'block_event' || ev.name !== 'program_status_changed') return undefined;
  const state = (ev.payload?.record as { state?: string } | undefined)?.state;
  return state === 'working' || state === 'blocked' ? ev.blockId : undefined;
}

/**
 * Follow the blocks whether or not a list is being built: a turn can start and
 * finish between two lists, and an agent can finish in front of someone who
 * leaves before the next one.
 */
export function startSeenState(): void {
  rexClient.onEvent((ev) => {
    const blockId = workingBlockOf(ev);
    if (blockId) seenState.noteWork(blockId);
  });
  backend.onPanesChanged(() => {
    if (seenState.viewed().size === 0) return;
    backend
      .listSessions()
      .then((sessions) => seenState.settle(sessions))
      .catch(() => {});
  });
}
