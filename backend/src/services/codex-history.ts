import { createReadStream, existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ConversationMessage, HistorySession } from '../../../shared/types';
import { claudeProjectDirName } from '../utils/claude-project-path';
import { readRolloutTail } from './codex';
import { CodexConversationService, codexFormat } from './codex-conversation';
import type { ProjectInfo } from './session-history';
import type { TranscriptSource } from './transcript-pages';
import { homeShortPath } from '../utils/home-path';
import { readFileTailSync } from '../utils/file-slice';

interface RolloutInfo {
  rolloutPath: string;
  sessionId: string;
  cwd: string;
  firstPrompt?: string;
  recap?: string;
  modified: string;
}

/** The finished answer sits near the end; a tail this long reaches it past any tool output. */
const RECAP_TAIL_BYTES = 512 * 1024;

/**
 * Encode an absolute path into the same dirName key that Claude uses
 * (`~/.claude/projects/-home-m0a-hrdle/...`), so Claude and Codex
 * sessions for the same project bucket share one ProjectInfo entry.
 */
function encodeCwd(cwd: string): string {
  return claudeProjectDirName(cwd);
}

function promptText(payload: {
  type?: string;
  message?: string;
  item?: { type?: string; content?: Array<{ text?: unknown }> };
}): string {
  if (payload.type === 'user_message') return typeof payload.message === 'string' ? payload.message : '';
  if (payload.type === 'item_completed' && payload.item?.type === 'UserMessage' && Array.isArray(payload.item.content)) {
    return payload.item.content.map(p => (typeof p?.text === 'string' ? p.text : '')).join('\n');
  }
  return '';
}

/**
 * Reads session history from Codex rollout JSONL files.
 *
 * Rollouts live under `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`.
 * The first event in a rollout is `session_meta` with `id` / `cwd`;
 * the prompt text is in `event_msg/user_message`, or in an
 * `event_msg/item_completed` whose item is a `UserMessage` in rollouts from
 * newer Codex CLIs.
 *
 * We avoid parsing the whole file for the listing flow — only the
 * first ~50 lines are scanned to extract metadata + first prompt.
 */
export class CodexHistoryService {
  private sessionsDir: string;
  private conversationService: CodexConversationService;
  private cache = new Map<string, { mtimeMs: number; info: RolloutInfo | null }>();

  constructor(
    sessionsDir = join(homedir(), '.codex', 'sessions'),
    conversationService = new CodexConversationService(),
  ) {
    this.sessionsDir = sessionsDir;
    this.conversationService = conversationService;
  }

  /** Walk the date-partitioned tree and return absolute paths of all rollout files. */
  private async listRolloutPaths(): Promise<string[]> {
    const results: string[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      let entries: string[];
      try {
        entries = await readdir(dir);
      } catch {
        return;
      }
      await Promise.all(entries.map(async (name) => {
        const full = join(dir, name);
        try {
          const s = await stat(full);
          if (s.isDirectory() && depth < 3) {
            await walk(full, depth + 1);
          } else if (s.isFile() && name.endsWith('.jsonl') && name.startsWith('rollout-')) {
            results.push(full);
          }
        } catch {
          // ignore unreadable entries
        }
      }));
    };
    await walk(this.sessionsDir, 0);
    return results;
  }

  private async readRolloutInfo(rolloutPath: string): Promise<RolloutInfo | null> {
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(rolloutPath)).mtimeMs;
    } catch {
      return null;
    }
    const cached = this.cache.get(rolloutPath);
    if (cached && cached.mtimeMs === mtimeMs) return cached.info;

    let sessionId: string | undefined;
    let cwd: string | undefined;
    let firstPrompt: string | undefined;
    let linesRead = 0;
    const maxLines = 200; // first prompt often appears within the first dozens of events

    try {
      const fileStream = createReadStream(rolloutPath);
      const rl = createInterface({ input: fileStream, crlfDelay: Infinity });
      for await (const line of rl) {
        linesRead++;
        if (linesRead > maxLines && firstPrompt) break;
        if (!line.trim()) continue;
        let event: {
          type?: string;
          payload?: {
            id?: string;
            cwd?: string;
            type?: string;
            message?: string;
            item?: { type?: string; content?: Array<{ text?: unknown }> };
          };
        };
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        const payload = event.payload;
        if (!payload) continue;
        if (event.type === 'session_meta') {
          if (typeof payload.id === 'string') sessionId = payload.id;
          if (typeof payload.cwd === 'string') cwd = payload.cwd;
        } else if (event.type === 'event_msg' && !firstPrompt) {
          const content = promptText(payload).trim();
          if (content) firstPrompt = content.length > 100 ? `${content.slice(0, 100)}...` : content;
        }
        if (sessionId && cwd && firstPrompt) break;
      }
      rl.close();
      fileStream.destroy();
    } catch {
      // fall through; partial info still usable
    }

    // Fallback: id encoded in the filename (`rollout-<ts>-<uuid>.jsonl`)
    if (!sessionId) {
      const m = rolloutPath.match(/rollout-[\d-T]+-([0-9a-f-]+)\.jsonl$/);
      if (m) sessionId = m[1];
    }

    const info: RolloutInfo | null = sessionId && cwd
      ? {
          rolloutPath,
          sessionId,
          cwd,
          firstPrompt,
          recap: readRolloutTail(readFileTailSync(rolloutPath, RECAP_TAIL_BYTES) ?? '').recap,
          modified: new Date(mtimeMs).toISOString(),
        }
      : null;
    this.cache.set(rolloutPath, { mtimeMs, info });
    return info;
  }

  private async listRollouts(): Promise<RolloutInfo[]> {
    const paths = await this.listRolloutPaths();
    const infos = await Promise.all(paths.map((p) => this.readRolloutInfo(p)));
    return infos.filter((x): x is RolloutInfo => x !== null);
  }

  /** Group rollouts by cwd → ProjectInfo. dirName matches Claude's encoding. */
  async getProjects(): Promise<ProjectInfo[]> {
    const rollouts = await this.listRollouts();
    const byDir = new Map<string, ProjectInfo>();
    for (const r of rollouts) {
      const dirName = encodeCwd(r.cwd);
      const projectName = homeShortPath(r.cwd);
      const existing = byDir.get(dirName);
      if (existing) {
        existing.sessionCount++;
        if (!existing.latestModified || r.modified > existing.latestModified) {
          existing.latestModified = r.modified;
        }
      } else {
        byDir.set(dirName, {
          dirName,
          projectPath: r.cwd,
          projectName,
          sessionCount: 1,
          latestModified: r.modified,
        });
      }
    }
    return Array.from(byDir.values());
  }

  async getProjectSessions(dirName: string): Promise<HistorySession[]> {
    const rollouts = await this.listRollouts();
    const sessions: HistorySession[] = [];
    for (const r of rollouts) {
      if (encodeCwd(r.cwd) !== dirName) continue;
      sessions.push(this.toHistorySession(r));
    }
    sessions.sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime());
    return sessions;
  }

  async getRecentSessions(limit = 30): Promise<HistorySession[]> {
    const rollouts = await this.listRollouts();
    rollouts.sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime());
    return rollouts.slice(0, limit).map((r) => this.toHistorySession(r));
  }

  async searchSessions(query: string, limit = 50): Promise<HistorySession[]> {
    if (!query.trim()) return [];
    const needle = query.toLowerCase();
    const rollouts = await this.listRollouts();
    const matches: HistorySession[] = [];
    for (const r of rollouts) {
      const haystack = `${r.cwd} ${r.firstPrompt ?? ''}`.toLowerCase();
      if (haystack.includes(needle)) {
        matches.push(this.toHistorySession(r));
        if (matches.length >= limit) break;
      }
    }
    matches.sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime());
    return matches;
  }

  /**
   * The conversation for a session id: the active threads table first, then
   * the rollout files for an archived thread. An id neither knows has no
   * conversation - the newest rollout in the same directory may be another
   * Codex session's.
   */
  async getConversation(sessionId: string): Promise<ConversationMessage[]> {
    const viaDb = await this.conversationService.getConversation(sessionId);
    if (viaDb.length > 0) return viaDb;
    const rollouts = await this.listRollouts();
    const hit = rollouts.find((r) => r.sessionId === sessionId);
    return hit ? this.conversationService.readRollout(hit.rolloutPath) : [];
  }

  async getTranscript(sessionId: string): Promise<TranscriptSource | undefined> {
    const viaDb = this.conversationService.lookupRolloutPath(sessionId);
    const path =
      viaDb && existsSync(viaDb) ? viaDb : (await this.listRollouts()).find((r) => r.sessionId === sessionId)?.rolloutPath;
    return path ? { path, format: codexFormat } : undefined;
  }

  /**
   * Codex links its files relative to the directory it was started in
   * (`storyboard/v2/02.png`). That is the rollout's directory; the pane's
   * path is not a substitute, since a pane running Codex is listed with none.
   */
  async getConversationCwd(sessionId: string): Promise<string | undefined> {
    const viaDb = this.conversationService.lookupRolloutPath(sessionId);
    if (viaDb) {
      const info = await this.readRolloutInfo(viaDb);
      if (info) return info.cwd;
    }
    const rollouts = await this.listRollouts();
    return rollouts.find((r) => r.sessionId === sessionId)?.cwd;
  }

  private toHistorySession(r: RolloutInfo): HistorySession {
    return {
      sessionId: r.sessionId,
      projectPath: r.cwd,
      projectName: homeShortPath(r.cwd),
      firstPrompt: r.firstPrompt,
      lastPrompt: r.firstPrompt,
      recap: r.recap,
      modified: r.modified,
      agent: 'codex',
    };
  }
}
