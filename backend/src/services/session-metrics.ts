import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { stat } from 'node:fs/promises';
import type { SessionMetrics } from '../../../shared/types';
import { claudeProjectDirName } from '../utils/claude-project-path';
import { markBefore, readCompleteLines } from '../utils/jsonl-tail';
import { locateSessionFile } from '../utils/locate-session-file';
import { askForModelCatalog, knownMaxInputTokens } from './anthropic-models';

function pathToProjectDir(workingDir: string): string {
  return path.join(os.homedir(), '.claude', 'projects', claudeProjectDirName(workingDir));
}

interface ProcessTable {
  tree: Map<number, number[]>;   // ppid -> [child pids]
  rss: Map<number, number>;      // pid -> RSS bytes
}

let psCache: { timestamp: number; table: ProcessTable } | null = null;
const PS_CACHE_TTL_MS = 1000;

async function getProcessTable(): Promise<ProcessTable> {
  if (psCache && Date.now() - psCache.timestamp < PS_CACHE_TTL_MS) {
    return psCache.table;
  }
  // `ps -A -o pid=,ppid=,rss=` works identically on Linux and macOS.
  // `=` suppresses the header; RSS is in kilobytes on both platforms.
  const proc = Bun.spawn(['ps', '-A', '-o', 'pid=,ppid=,rss='], { stdout: 'pipe', stderr: 'pipe' });
  const text = await new Response(proc.stdout).text();
  await proc.exited;

  const rss = new Map<number, number>();
  const tree = new Map<number, number[]>();
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
    if (!m?.[1] || !m[2] || !m[3]) continue;
    const pid = Number.parseInt(m[1], 10);
    const ppid = Number.parseInt(m[2], 10);
    const rssKb = Number.parseInt(m[3], 10);
    rss.set(pid, rssKb * 1024);
    const children = tree.get(ppid);
    if (children) children.push(pid);
    else tree.set(ppid, [pid]);
  }
  const table: ProcessTable = { tree, rss };
  psCache = { timestamp: Date.now(), table };
  return table;
}

async function getProcessTreeRSS(pid: number): Promise<number> {
  const { tree, rss } = await getProcessTable();
  const queue: number[] = [pid];
  const visited = new Set<number>();
  let totalBytes = 0;
  while (queue.length > 0) {
    const p = queue.shift();
    if (p === undefined || visited.has(p)) continue;
    visited.add(p);
    totalBytes += rss.get(p) ?? 0;
    const children = tree.get(p);
    if (children) for (const c of children) if (!visited.has(c)) queue.push(c);
  }
  return totalBytes;
}

interface ClaudeUsage {
  totalInputTokens: number;
  totalCacheCreationTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  contextTokens: number;
  latestModel?: string;
}

interface UsageRead {
  ino: number;
  size: number;
  mtimeMs: number;
  /** Just past the last line counted, and the text right before it. */
  offset: number;
  mark: number;
  usage: ClaudeUsage;
}

const NO_USAGE: ClaudeUsage = {
  totalInputTokens: 0,
  totalCacheCreationTokens: 0,
  totalCacheReadTokens: 0,
  totalOutputTokens: 0,
  contextTokens: 0,
};

/** Unread bytes a caller waits for; past it the read goes on without them. */
const WAIT_FOR_BYTES = 1024 * 1024;

const reads = new Map<string, UsageRead>();
const reading = new Set<string>();
/** The long reads, one after another: a restart finds every session's at once. */
let longReads: Promise<void> = Promise.resolve();

function addUsage(usage: ClaudeUsage, line: string): void {
  let message: { model?: unknown; usage?: Record<string, unknown> } | undefined;
  try {
    message = JSON.parse(line)?.message;
  } catch {
    return;
  }
  const counts = message?.usage;
  if (!counts || typeof counts !== 'object') return;
  const input = Number(counts.input_tokens) || 0;
  const created = Number(counts.cache_creation_input_tokens) || 0;
  const cached = Number(counts.cache_read_input_tokens) || 0;
  usage.totalInputTokens += input;
  usage.totalCacheCreationTokens += created;
  usage.totalCacheReadTokens += cached;
  usage.totalOutputTokens += Number(counts.output_tokens) || 0;
  // The latest answer's context is what it was sent.
  usage.contextTokens = input + created + cached;
  const model = message?.model;
  if (typeof model === 'string' && model && model !== '<synthetic>') usage.latestModel = model;
}

/** What was read of this file, if it is still the file that was read. */
async function readSoFar(filePath: string, ino: number, size: number): Promise<UsageRead | undefined> {
  const last = reads.get(filePath);
  if (last && last.ino === ino && last.offset <= size && (await markBefore(filePath, last.offset)) === last.mark) return last;
  reads.delete(filePath);
  return undefined;
}

async function readOn(filePath: string): Promise<void> {
  // Looked at again here: a long read can have waited its turn while the file was replaced.
  const { ino, size, mtimeMs } = await stat(filePath);
  const from = await readSoFar(filePath, ino, size);
  const usage = { ...(from?.usage ?? NO_USAGE) };
  const offset = await readCompleteLines(filePath, from?.offset ?? 0, (line) => addUsage(usage, line), undefined, '"usage"');
  if (offset === null) reads.delete(filePath);
  else reads.set(filePath, { ino, size, mtimeMs, offset, mark: await markBefore(filePath, offset), usage });
}

/**
 * What a Claude transcript has used, read on from where the last call stopped.
 * A long stretch not read yet is read behind the caller, who gets the totals
 * as of the last read, or nothing where there has been none.
 */
export async function claudeUsageOf(filePath: string): Promise<ClaudeUsage | undefined> {
  try {
    const { ino, size, mtimeMs } = await stat(filePath);
    const last = reads.get(filePath);
    if (reading.has(filePath)) return last?.usage;
    if (last && last.ino === ino && last.size === size && last.mtimeMs === mtimeMs) return last.usage;
    // Taken before the next await, or two callers would both read on from here.
    reading.add(filePath);
    let behind = false;
    try {
      const from = await readSoFar(filePath, ino, size);
      if (size - (from?.offset ?? 0) <= WAIT_FOR_BYTES) {
        await readOn(filePath);
      } else {
        behind = true;
        // Its context is a share of the model's, so that is asked for meanwhile.
        askForModelCatalog();
        longReads = longReads
          .then(() => readOn(filePath))
          .catch((err) => console.warn('[metrics] could not read usage:', err))
          .finally(() => reading.delete(filePath));
      }
    } finally {
      if (!behind) reading.delete(filePath);
    }
    return reads.get(filePath)?.usage;
  } catch {
    return undefined;
  }
}

export interface MetricsInput {
  ccSessionId?: string;
  workingDir?: string;
  pids?: (number | undefined)[];
}

export async function computeSessionMetrics(input: MetricsInput): Promise<SessionMetrics | undefined> {
  const { ccSessionId, workingDir, pids } = input;
  const metrics: SessionMetrics = {};

  if (ccSessionId && workingDir) {
    const projectDir = pathToProjectDir(workingDir);
    const byPath = path.join(projectDir, `${ccSessionId}.jsonl`);
    // The cwd names a project directory that may never have been written to —
    // rename a working directory under a running agent and it stops matching.
    // The id is unique, so a scan of every project settles it.
    const filePath = fs.existsSync(byPath)
      ? byPath
      : ((await locateSessionFile(ccSessionId)) ?? byPath);
    const usage = await claudeUsageOf(filePath);
    if (usage) {
      const contextMaxTokens = knownMaxInputTokens(usage.latestModel);
      metrics.contextTokens = usage.contextTokens;
      metrics.contextMaxTokens = contextMaxTokens;
      metrics.contextPercent = contextMaxTokens
        ? Math.min(100, Math.round((usage.contextTokens / contextMaxTokens) * 1000) / 10)
        : undefined;
      metrics.totalInputTokens = usage.totalInputTokens;
      metrics.totalCacheCreationTokens = usage.totalCacheCreationTokens;
      metrics.totalCacheReadTokens = usage.totalCacheReadTokens;
      metrics.totalOutputTokens = usage.totalOutputTokens;
      // Effective usage = input + cache_creation + output (cache_read is billed at 10%, treated as noise)
      metrics.totalTokens = usage.totalInputTokens + usage.totalCacheCreationTokens + usage.totalOutputTokens;
      metrics.model = usage.latestModel;
    }
  }

  if (pids && pids.length > 0) {
    const validPids = pids.filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
    if (validPids.length > 0) {
      let total = 0;
      for (const pid of validPids) {
        total += await getProcessTreeRSS(pid);
      }
      metrics.memoryRssBytes = total;
    }
  }

  if (Object.keys(metrics).length === 0) return undefined;
  return metrics;
}
