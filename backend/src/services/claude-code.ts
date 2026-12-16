import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { claudeProjectDirName } from '../utils/claude-project-path';
import { locateSessionFile } from '../utils/locate-session-file';
import { readLastLines } from '../utils/read-last-lines';
import { type MainReply, replyFromLines } from './main-reply';
import { parseRecapFromLines, RECAP_SCAN_LINES, type RecapEntry } from '../utils/recap-scanner';

interface ClaudeCodeSession {
  sessionId: string;
  summary?: string;
  firstPrompt?: string;
  messageCount?: number;
  modified?: string;
  gitBranch?: string;
  projectPath?: string;
  waitingToolName?: string;
  firstMessageId?: string;  // For session matching with history
  lastRecap?: RecapEntry;
  /** The last thing Claude said, as plain text. */
  lastReply?: MainReply;
  /**
   * The transcript this was read from, and the project directory holding it.
   * Both are carried rather than re-derived from `projectPath`: the directory
   * name is a lossy encoding of a path, and after a `mv` of the working
   * directory the two no longer agree at all (the transcript stays where the
   * agent started, the pane's cwd follows the rename).
   */
  filePath?: string;
  projectDirName?: string;
}

/** Cached session data with mtime for staleness check */
interface CachedSessionData {
  data: ClaudeCodeSession;
  fileMtime: number;
  timestamp: number;
}

export class ClaudeCodeService {
  private claudeDir: string;


  // Cache for session data keyed by file path (avoids re-reading JSONL files).
  // Longer than the 5s sessions-push interval so back-to-back pushes stay on the
  // mtime-checked cache instead of re-reading every JSONL each cycle.
  private sessionDataCache = new Map<string, CachedSessionData>();
  private static readonly SESSION_DATA_CACHE_TTL = 30_000; // 30 seconds

  // Hard cap on the cache: a long-lived singleton would otherwise keep an entry
  // for every session it ever saw. Evict on insert by sweeping expired entries
  // first, then dropping the oldest (Map insertion order) until size <= cap.
  private static readonly CACHE_MAX_ENTRIES = 1000;

  private static evictAndCap<V extends { timestamp: number }>(
    cache: Map<string, V>,
    ttlMs: number,
  ): void {
    const now = Date.now();
    for (const [key, value] of cache) {
      if (now - value.timestamp >= ttlMs) cache.delete(key);
    }
    while (cache.size > ClaudeCodeService.CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  constructor(projectsDir?: string) {
    // The argument exists for tests: Bun caches `os.homedir()`, so a fixture
    // cannot redirect this by setting HOME, and the alternative is writing
    // fixtures into the reader's real transcripts.
    this.claudeDir = projectsDir ?? join(homedir(), '.claude', 'projects');
  }

  /**
   * Read `~/.claude/sessions/<pid>.json` state files and build a map from the
   * Claude Code session id (the `.jsonl` UUID) to its Remote Control
   * `bridgeSessionId` (`session_…`). Only sessions with Remote Control active
   * carry a non-null `bridgeSessionId`; others are skipped. Used to surface an
   * "Open in Claude app" deep link (`https://claude.ai/code/<bridgeSessionId>`).
   */
  async getBridgeSessionIds(): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const dir = join(homedir(), '.claude', 'sessions');
    let files: string[];
    try {
      files = await readdir(dir);
    } catch {
      return map; // dir may not exist (Remote Control never used)
    }
    await Promise.all(
      files
        .filter((f) => f.endsWith('.json'))
        .map(async (f) => {
          try {
            const raw = await readFile(join(dir, f), 'utf-8');
            const data = JSON.parse(raw) as { sessionId?: unknown; bridgeSessionId?: unknown };
            if (
              typeof data.sessionId === 'string' &&
              typeof data.bridgeSessionId === 'string' &&
              data.bridgeSessionId.length > 0
            ) {
              map.set(data.sessionId, data.bridgeSessionId);
            }
          } catch {
            // ignore unreadable / malformed individual files
          }
        }),
    );
    return map;
  }

  /**
   * Convert a path to Claude Code project directory name
   * e.g., /home/m0a/hrdle -> -home-m0a-hrdle
   */
  private pathToProjectName(path: string): string {
    return claudeProjectDirName(path);
  }


  /**
   * Read the last user message from a session jsonl file (for current conversation)
   */
  private async readLastUserMessage(filePath: string): Promise<string | null> {
    try {
      const text = await readLastLines(filePath, 100);
      if (!text) return null;

      const lines = text.trim().split('\n').reverse();
      for (const line of lines) {
        try {
          const entry = JSON.parse(line);
          if (entry.type === 'user' && entry.message?.content) {
            let content = entry.message.content;
            // Handle array content (extract first text block)
            if (Array.isArray(content)) {
              const textBlock = content.find((block: { type: string; text?: string }) =>
                block.type === 'text' && typeof block.text === 'string'
              );
              if (!textBlock?.text) continue;
              content = textBlock.text;
            }
            if (typeof content !== 'string' || content.length === 0) continue;
            if (content.startsWith('[Request interrupted')) continue;
            if (content.startsWith('Implement the following plan:')) continue;
            // Skip system-generated messages
            if (content.startsWith('<task-notification>')) continue;
            if (content.startsWith('<system-reminder>')) continue;
            if (content.trim().startsWith('<')) continue; // Skip any XML-like content
            if (content.startsWith('[Image:')) continue; // Skip image references
            if (content.startsWith('{')) continue; // Skip JSON-like content
            // Return truncated message
            return content.slice(0, 100) + (content.length > 100 ? '...' : '');
          }
        } catch {
          // Skip invalid JSON lines
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Check if the session is waiting for user input by reading the jsonl file
   * Returns the tool name if waiting, null otherwise
   */
  private async checkWaitingState(filePath: string): Promise<string | null> {
    try {
      const text = await readLastLines(filePath, 50);
      if (!text) return null;

      const lines = text.trim().split('\n');
      interface JsonlEntry {
        type: string;
        message?: {
          content?: Array<{ type: string; name?: string; id?: string; tool_use_id?: string }>;
          stop_reason?: string | null;
        };
        toolUseResult?: unknown;
      }
      const entries: JsonlEntry[] = [];

      for (const line of lines) {
        try {
          entries.push(JSON.parse(line));
        } catch {
          // Skip invalid JSON
        }
      }

      // Filter to only user/assistant messages (ignore system, progress, etc.)
      const conversationEntries = entries.filter(e =>
        e.type === 'user' || e.type === 'assistant'
      );

      if (conversationEntries.length === 0) {
        return null;
      }

      // Step 1: Find the last assistant message (searching backwards)
      let lastToolUse: { name: string; id: string } | null = null;
      let lastAssistantEntry: JsonlEntry | null = null;
      let lastAssistantIndex = -1;

      for (let i = conversationEntries.length - 1; i >= 0; i--) {
        const entry = conversationEntries[i];
        if (entry.type === 'assistant' && entry.message?.content) {
          lastAssistantEntry = entry;
          lastAssistantIndex = i;
          for (const block of entry.message.content) {
            if (block.type === 'tool_use' && block.name && block.id) {
              lastToolUse = { name: block.name, id: block.id };
              break;
            }
          }
          break;
        }
      }

      // If no assistant message found, not waiting
      if (lastAssistantIndex === -1 || !lastAssistantEntry) {
        return null;
      }

      // Step 2: If assistant message has tool_use, check for tool_result
      if (lastToolUse) {
        // Check if tool_result exists after this tool_use
        let hasResult = false;
        for (let i = lastAssistantIndex + 1; i < conversationEntries.length; i++) {
          const entry = conversationEntries[i];
          if (entry.type === 'user' && entry.message?.content) {
            for (const block of entry.message.content) {
              if (block.type === 'tool_result' && block.tool_use_id === lastToolUse.id) {
                hasResult = true;
                break;
              }
            }
          }
          if (hasResult) break;
        }
        if (!hasResult) {
          // Tool use is pending - waiting for permission or execution
          return lastToolUse.name;
        }
      }

      // Step 3: Check if conversation ended with end_turn (waiting for next user input)
      const stopReason = lastAssistantEntry.message?.stop_reason;
      if (stopReason === 'end_turn') {
        // Assistant finished speaking, waiting for user input
        // Check if there's a user message after this
        const hasUserAfter = conversationEntries.slice(lastAssistantIndex + 1).some(
          e => e.type === 'user' && e.message?.content?.some(
            (b: { type: string }) => b.type === 'text'
          )
        );
        if (!hasUserAfter) {
          return 'UserInput'; // Special marker for text input waiting
        }
      }

      // Step 4: If the last entry is a tool_result (all tool_uses resolved)
      // but no new assistant message followed, check stop_reason to determine state.
      // stop_reason=tool_use means Claude intended to continue → likely waiting for permission on next tool.
      // stop_reason=end_turn would have been caught in Step 3.
      const lastEntry = conversationEntries[conversationEntries.length - 1];
      if (lastEntry.type === 'user' && lastEntry.message?.content?.some(
        (b: { type: string }) => b.type === 'tool_result'
      )) {
        const stopReason2 = lastAssistantEntry.message?.stop_reason;
        if (stopReason2 === 'tool_use') {
          // Claude was mid-turn with more tools to use → likely waiting for permission
          return 'PendingTool';
        }
        return 'UserInput';
      }

      return null;
    } catch {
      return null;
    }
  }

  /**
   * Read the first prompt from a session jsonl file
   */
  private async readFirstPromptFromFile(filePath: string): Promise<string | null> {
    return new Promise((resolve) => {
      try {
        const stream = createReadStream(filePath, { encoding: 'utf-8' });
        const rl = createInterface({ input: stream, crlfDelay: Infinity });
        let linesRead = 0;
        const maxLines = 50;
        let resolved = false;

        const done = (value: string | null) => {
          if (resolved) return;
          resolved = true;
          rl.close();
          stream.destroy();
          resolve(value);
        };

        rl.on('line', (line) => {
          if (resolved) return;
          linesRead++;
          if (linesRead > maxLines) {
            done(null);
            return;
          }

          try {
            const entry = JSON.parse(line);
            if (entry.type === 'user' && entry.message?.content) {
              let content = entry.message.content;
              // Handle array content (extract first text block)
              if (Array.isArray(content)) {
                const textBlock = content.find((block: { type: string; text?: string }) =>
                  block.type === 'text' && typeof block.text === 'string'
                );
                if (!textBlock?.text) return;
                content = textBlock.text;
              }
              if (typeof content !== 'string' || content.length === 0) return;
              if (content.startsWith('[Request interrupted')) return;
              if (content.startsWith('Implement the following plan:')) {
                done('(resumed session)');
                return;
              }
              // Skip system-generated messages
              if (content.trim().startsWith('<')) return;
              if (content.startsWith('[Image:')) return;
              if (content.startsWith('{')) return;
              done(content.slice(0, 100) + (content.length > 100 ? '...' : ''));
              return;
            }
          } catch {
            // Skip invalid JSON lines
          }
        });

        rl.on('close', () => done(null));
        rl.on('error', () => done(null));
      } catch {
        resolve(null);
      }
    });
  }

  /**
   * Read the first user message UUID (for session matching with history)
   */
  private async readFirstMessageId(filePath: string): Promise<string | null> {
    return new Promise((resolve) => {
      try {
        const stream = createReadStream(filePath, { encoding: 'utf-8' });
        const rl = createInterface({ input: stream, crlfDelay: Infinity });
        let resolved = false;

        const done = (value: string | null) => {
          if (resolved) return;
          resolved = true;
          rl.close();
          stream.destroy();
          resolve(value);
        };

        rl.on('line', (line) => {
          if (resolved) return;
          try {
            const entry = JSON.parse(line);
            // Use first user message uuid (same as session-history.ts)
            if (entry.type === 'user' && entry.uuid) {
              done(entry.uuid);
              return;
            }
          } catch {
            // Skip invalid JSON lines
          }
        });

        rl.on('close', () => done(null));
        rl.on('error', () => done(null));
      } catch {
        resolve(null);
      }
    });
  }

  /**
   * Read session data from a JSONL file with mtime-based caching.
   * Returns cached data if file mtime hasn't changed and cache is within TTL.
   */
  private async readSessionDataCached(filePath: string, sessionId: string, projectPath: string): Promise<ClaudeCodeSession | null> {
    try {
      const fileStat = await stat(filePath);

      // Check cache: if mtime unchanged and within TTL, return cached
      const cached = this.sessionDataCache.get(filePath);
      if (
        cached &&
        cached.fileMtime === fileStat.mtimeMs &&
        Date.now() - cached.timestamp < ClaudeCodeService.SESSION_DATA_CACHE_TTL
      ) {
        return cached.data;
      }

      const [firstPrompt, lastUserMessage, waitingToolName, firstMessageId, tail] = await Promise.all([
        this.readFirstPromptFromFile(filePath),
        this.readLastUserMessage(filePath),
        this.checkWaitingState(filePath),
        this.readFirstMessageId(filePath),
        readLastLines(filePath, RECAP_SCAN_LINES),
      ]);

      const tailLines = tail.trim().split('\n');

      const data: ClaudeCodeSession = {
        sessionId,
        filePath,
        projectDirName: basename(dirname(filePath)),
        summary: lastUserMessage || undefined,
        firstPrompt: firstPrompt || undefined,
        modified: new Date(fileStat.mtimeMs).toISOString(),
        projectPath,

        waitingToolName: waitingToolName || undefined,
        firstMessageId: firstMessageId || undefined,
        lastRecap: parseRecapFromLines(tailLines) || undefined,
        lastReply: replyFromLines(tailLines),
      };

      ClaudeCodeService.evictAndCap(this.sessionDataCache, ClaudeCodeService.SESSION_DATA_CACHE_TTL);
      this.sessionDataCache.set(filePath, {
        data,
        fileMtime: fileStat.mtimeMs,
        timestamp: Date.now(),
      });

      return data;
    } catch {
      return null;
    }
  }

  /**
   * Locate the conversation `.jsonl` for a session id across ALL projects
   * and return the `cwd` recorded inside it. Resume flows need this because
   * the caller's projectPath can be stale — e.g. a lost session recorded
   * after the agent exited, when the pane cwd had fallen back to the shell's
   * home — and `claude -r` only finds conversations from the project
   * directory they belong to.
   */
  async resolveSessionCwd(sessionId: string): Promise<string | null> {
    const filePath = await this.locateSessionFile(sessionId);
    if (!filePath) return null;
    return this.readRecordedCwd(filePath);
  }

  /** See `locateSessionFile` — the id is exact where the cwd is a guess. */
  private locateSessionFile(sessionId: string): Promise<string | null> {
    return locateSessionFile(sessionId, this.claudeDir);
  }

  /** The first `cwd` recorded in a transcript; it appears within the head. */
  private async readRecordedCwd(filePath: string): Promise<string | null> {
    const stream = createReadStream(filePath, { start: 0, end: 262_144 });
    const rl = createInterface({ input: stream });
    try {
      let scanned = 0;
      for await (const line of rl) {
        if (++scanned > 200) break;
        try {
          const d = JSON.parse(line) as { cwd?: string };
          if (typeof d.cwd === 'string' && d.cwd.startsWith('/')) {
            return d.cwd;
          }
        } catch {
          // truncated / malformed line
        }
      }
    } catch {
      // unreadable file
    } finally {
      // `rl.close()` leaves the file open: a read that returns early holds its
      // descriptor until the process exits, and this runs on every session
      // push. Past about ten thousand of them, `Bun.spawn` on macOS hands a
      // child a stdin that reads as closed, and a pane controller dies on
      // arrival with exit code 0 and nothing on stderr.
      rl.close();
      stream.destroy();
    }
    return null;
  }

  /**
   * Get Claude Code session info by session ID.
   *
   * The cwd is a hint about where to look first, never the answer: it decides
   * a project directory name, and that name goes stale the moment the working
   * directory is renamed under a running agent. So a miss falls through to
   * ancestors and finally to a scan of every project, which is exact because
   * the id is unique — nothing here is allowed to answer with a session other
   * than the one asked for.
   */
  async getSessionById(sessionId: string, workingDir: string): Promise<ClaudeCodeSession | null> {
    try {
      const projectName = this.pathToProjectName(workingDir);
      const projectDir = join(this.claudeDir, projectName);
      const filePath = join(projectDir, `${sessionId}.jsonl`);

      const result = await this.readSessionDataCached(filePath, sessionId, workingDir);
      if (result) return result;

      // Try parent directories
      let currentPath = workingDir;
      while (currentPath && currentPath !== '/') {
        const parentPath = currentPath.substring(0, currentPath.lastIndexOf('/'));
        if (parentPath === currentPath) break;
        currentPath = parentPath || '/';

        const parentProjectName = this.pathToProjectName(currentPath);
        const parentProjectDir = join(this.claudeDir, parentProjectName);
        const parentFilePath = join(parentProjectDir, `${sessionId}.jsonl`);

        const parentResult = await this.readSessionDataCached(parentFilePath, sessionId, currentPath);
        if (parentResult) return parentResult;
      }

      // Nowhere the cwd points to. Ask every project directory instead: the
      // transcript of a session whose directory was renamed is still exactly
      // where the agent started writing it.
      const located = await this.locateSessionFile(sessionId);
      if (located) {
        const recordedCwd = await this.readRecordedCwd(located);
        const anyProject = await this.readSessionDataCached(
          located,
          sessionId,
          recordedCwd ?? workingDir,
        );
        if (anyProject) return anyProject;
      }

      return null;
    } catch {
      return null;
    }
  }
}
