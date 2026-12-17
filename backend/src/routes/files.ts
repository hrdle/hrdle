import { Hono, type Context } from 'hono';
import { readFile, mkdir, realpath, stat } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { FileConflictError, FileService } from '../services/file-service';
import { FileChangeTracker } from '../services/file-change-tracker';
import { backend } from '../services/backend';
import { issueMediaTicket } from '../services/media-ticket';
import type { FileListResponse, FileReadResponse, FileChangesResponse, FileInfo, GitChangesResponse, GitDiffResponse, GitFileChange, GitChangeStatus } from '../../../shared/types';
import { TMP_PATHS } from '../../../shared/identity';

const fileService = new FileService();

/**
 * What the file viewer may read and write: the home directory, so a person can
 * reach a config or another project from the phone - the same boundary
 * `/browse` and `/mkdir` use - plus any live session's directory, which may sit
 * outside home (`/tmp`, `/opt`) and was reachable before the boundary widened.
 * Returns the base that holds `path`, or null when none does.
 */
async function baseFor(path: string): Promise<string | null> {
  const home = homedir();
  if (await fileService.validatePathWithParent(path, home)) return home;
  const sessions = await backend.listSessions();
  for (const s of sessions) {
    for (const cand of [s.currentPath, ...(s.blocks ?? []).map((p) => p.path)]) {
      if (cand && (await fileService.validatePathWithParent(path, cand))) return cand;
    }
  }
  return null;
}

/**
 * Agents put what they made for a person in `/tmp` and link it from the chat
 * (Codex writes `sandbox:/tmp/...`), so the viewer reads there as well. Read
 * only: what an agent writes there for a moment is not the person's to edit
 * from the phone, and every write route keeps `baseFor`.
 */
const SHARED_TMP = '/tmp';

async function readBaseFor(path: string): Promise<string | null> {
  const base = await baseFor(path);
  if (base) return base;
  return (await fileService.validatePath(path, SHARED_TMP)) ? SHARED_TMP : null;
}
const changeTracker = new FileChangeTracker();

/**
 * The change and git routes run against a directory the client names, so it
 * MUST be the working directory of a live session/pane (or below one):
 * otherwise a client could point `git` at any repository on the host. The
 * candidate is resolved against the live-session list and compared by
 * realpath so a symlinked directory can't smuggle an off-tree path.
 */
async function isAllowedSessionDir(sessionWorkingDir: string): Promise<boolean> {
  let target: string;
  try {
    target = await realpath(sessionWorkingDir);
  } catch {
    return false;
  }
  const sessions = await backend.listSessions();
  for (const s of sessions) {
    for (const cand of [s.currentPath, ...(s.blocks ?? []).map((p) => p.path)]) {
      if (!cand) continue;
      let base: string;
      try {
        base = await realpath(cand);
      } catch {
        continue;
      }
      if (target === base || target.startsWith(`${base}/`)) return true;
    }
  }
  return false;
}

export const files = new Hono();

/**
 * GET /files/list - List directory contents
 * Query params:
 *   - path: Directory path to list
 */
files.get('/list', async (c) => {
  const path = c.req.query('path');

  if (!path) {
    return c.json({ error: 'Missing path parameter' }, 400);
  }

  const base = await readBaseFor(path);
  if (!base) return c.json({ error: 'Access denied' }, 403);

  try {
    const files = await fileService.listDirectory(path, base);
    const parentPath = fileService.getParentPath(path, base);

    const response: FileListResponse = {
      path,
      files,
      parentPath,
    };

    return c.json(response);
  } catch (error) {
    if (error instanceof Error && error.message.includes('Access denied')) {
      return c.json({ error: 'Access denied' }, 403);
    }
    return c.json({ error: 'Failed to list directory' }, 500);
  }
});

/**
 * GET /files/read - Read file contents
 * Query params:
 *   - path: File path to read
 *   - maxSize: Optional max file size in bytes (default 1MB)
 */
files.get('/read', async (c) => {
  const path = c.req.query('path');
  const maxSizeParam = c.req.query('maxSize');
  const maxSize = maxSizeParam ? parseInt(maxSizeParam, 10) : undefined;

  if (!path) {
    return c.json({ error: 'Missing path parameter' }, 400);
  }

  const base = await readBaseFor(path);
  if (!base) return c.json({ error: 'Access denied' }, 403);

  try {
    const file = await fileService.readFile(path, base, maxSize);

    const response: FileReadResponse = {
      file,
    };

    return c.json(response);
  } catch (error) {
    if (error instanceof Error) {
      if (error.message.includes('Access denied')) {
        return c.json({ error: 'Access denied' }, 403);
      }
      if (error.message.includes('Cannot read directory')) {
        return c.json({ error: 'Cannot read directory as file' }, 400);
      }
    }
    return c.json({ error: 'Failed to read file' }, 500);
  }
});

/**
 * GET /files/changes?dir=&sessionId= - Files a Claude conversation changed
 *   - dir: the working directory
 *   - sessionId: the block's Claude conversation id. Without it the answer is
 *     empty: a directory can hold several conversations, so it cannot name one
 */
files.get('/changes', async (c) => {
  const sessionWorkingDir = c.req.query('dir') ?? '';

  if (!sessionWorkingDir) {
    return c.json({ error: 'Missing dir parameter' }, 400);
  }

  if (!(await isAllowedSessionDir(sessionWorkingDir))) {
    return c.json({ error: 'Access denied' }, 403);
  }

  try {
    const sessionId = c.req.query('sessionId');
    const changes = sessionId
      ? await changeTracker.getChangesForSessionId(sessionWorkingDir, sessionId)
      : [];

    const response: FileChangesResponse = {
      sessionId: sessionWorkingDir,
      changes,
    };

    return c.json(response);
  } catch (_error) {
    return c.json({ error: 'Failed to get changes' }, 500);
  }
});

/**
 * GET /files/git-changes?dir= - Git-tracked changed files under a directory
 */
files.get('/git-changes', async (c) => {
  const workingDir = c.req.query('dir') ?? '';

  if (!workingDir) {
    return c.json({ error: 'Missing dir parameter' }, 400);
  }

  if (!(await isAllowedSessionDir(workingDir))) {
    return c.json({ error: 'Access denied' }, 403);
  }

  try {
    // Get current branch
    const branchProc = Bun.spawn(['git', '-C', workingDir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const branchOutput = await new Response(branchProc.stdout).text();
    await branchProc.exited;
    const branch = branchOutput.trim() || 'unknown';

    // Get git status
    const statusProc = Bun.spawn(['git', '-C', workingDir, 'status', '--porcelain'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const statusOutput = await new Response(statusProc.stdout).text();
    await statusProc.exited;

    const changes: GitFileChange[] = [];
    for (const line of statusOutput.split('\n')) {
      if (!line.trim()) continue;

      const indexStatus = line[0];
      const workTreeStatus = line[1];
      const filePath = line.slice(3).trim();

      // Skip empty paths
      if (!filePath) continue;

      // Handle renamed files (e.g., "R  old -> new")
      const actualPath = filePath.includes(' -> ') ? filePath.split(' -> ')[1] : filePath;

      // Staged changes
      if (indexStatus !== ' ' && indexStatus !== '?') {
        let status: GitChangeStatus = 'M';
        if (indexStatus === 'A') status = 'A';
        else if (indexStatus === 'D') status = 'D';
        else if (indexStatus === 'R') status = 'R';
        else if (indexStatus === 'U') status = 'U';
        changes.push({ path: actualPath, status, staged: true });
      }

      // Unstaged changes
      if (workTreeStatus !== ' ' && workTreeStatus !== '?') {
        // Don't add duplicate for same file if already added as staged
        const existingUnstaged = changes.find(ch => ch.path === actualPath && !ch.staged);
        if (!existingUnstaged) {
          let status: GitChangeStatus = 'M';
          if (workTreeStatus === 'D') status = 'D';
          else if (workTreeStatus === 'U') status = 'U';
          changes.push({ path: actualPath, status, staged: false });
        }
      }

      // Untracked files
      if (indexStatus === '?' && workTreeStatus === '?') {
        changes.push({ path: actualPath, status: '??', staged: false });
      }
    }

    const response: GitChangesResponse = { workingDir, changes, branch };
    return c.json(response);
  } catch (error) {
    console.error('Git changes error:', error);
    return c.json({ error: 'Failed to get git changes' }, 500);
  }
});

/**
 * GET /files/git-diff?dir=&path=&staged= - Unified diff for one file
 *   - path: relative to dir
 *   - staged: "true" for the staged diff
 */
files.get('/git-diff', async (c) => {
  const workingDir = c.req.query('dir') ?? '';
  const filePath = c.req.query('path');
  const staged = c.req.query('staged') === 'true';

  if (!workingDir || !filePath) {
    return c.json({ error: 'Missing dir or path parameter' }, 400);
  }

  if (!(await isAllowedSessionDir(workingDir))) {
    return c.json({ error: 'Access denied' }, 403);
  }

  try {
    const args = ['git', '-C', workingDir, 'diff'];
    if (staged) {
      args.push('--cached');
    }
    args.push('--', filePath);

    const proc = Bun.spawn(args, {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const diffOutput = await new Response(proc.stdout).text();
    await proc.exited;

    // If no diff output (e.g., untracked file), try to read the file content
    if (!diffOutput.trim()) {
      // For untracked files, generate a "new file" diff
      try {
        const fullPath = join(workingDir, filePath);
        // Confine the fallback read to the (session-validated) workingDir so a
        // relative path like "../../etc/passwd" can't escape it
        const realFullPath = await realpath(fullPath);
        const realWorkingDir = await realpath(workingDir);
        if (realFullPath !== realWorkingDir && !realFullPath.startsWith(`${realWorkingDir}/`)) {
          return c.json({ error: 'Access denied' }, 403);
        }
        const content = await readFile(realFullPath, 'utf-8');
        const lines = content.split('\n');
        const fakeDiff = [
          `--- /dev/null`,
          `+++ b/${filePath}`,
          `@@ -0,0 +1,${lines.length} @@`,
          ...lines.map(line => `+${line}`),
        ].join('\n');

        const response: GitDiffResponse = { diff: fakeDiff, path: filePath };
        return c.json(response);
      } catch {
        const response: GitDiffResponse = { diff: '', path: filePath };
        return c.json(response);
      }
    }

    const response: GitDiffResponse = { diff: diffOutput, path: filePath };
    return c.json(response);
  } catch (error) {
    console.error('Git diff error:', error);
    return c.json({ error: 'Failed to get git diff' }, 500);
  }
});

/**
 * GET /files/language - Get language identifier for syntax highlighting
 * Query params:
 *   - path: File path
 */
files.get('/language', async (c) => {
  const path = c.req.query('path');

  if (!path) {
    return c.json({ error: 'Missing path parameter' }, 400);
  }

  const language = fileService.getLanguageFromPath(path);
  const isImage = fileService.isImage(path);
  const isText = fileService.isTextFile(path);

  return c.json({ language, isImage, isText });
});

/**
 * GET /files/images/:filename - Serve conversation images
 * Only serves images from /tmp/hrdle-images/ for security
 */
const IMAGES_DIR = TMP_PATHS.imagesDir;

files.get('/images/:filename', async (c) => {
  const filename = c.req.param('filename');

  // Security: only allow alphanumeric, dash, dot for filename
  if (!filename || !/^[\w\-.]+\.(png|jpg|jpeg|gif|webp)$/i.test(filename)) {
    return c.json({ error: 'Invalid filename' }, 400);
  }

  const filePath = join(IMAGES_DIR, basename(filename));

  try {
    const data = await readFile(filePath);
    const ext = filename.split('.').pop()?.toLowerCase();
    const mimeTypes: Record<string, string> = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
    };

    return new Response(data, {
      headers: {
        'Content-Type': mimeTypes[ext || 'png'] || 'application/octet-stream',
        'Cache-Control': 'public, max-age=86400',
      },
    });
  } catch {
    return c.json({ error: 'Image not found' }, 404);
  }
});

/**
 * GET /files/browse - Browse directories (session-independent)
 * Query params:
 *   - path: Directory path to browse (optional, defaults to home)
 * Security: Only allows access within home directory
 */
files.get('/browse', async (c) => {
  const requestedPath = c.req.query('path') || homedir();
  const homeDir = homedir();

  try {
    // Resolve paths to prevent traversal attacks
    const resolvedHome = await realpath(homeDir);
    let resolvedPath: string;

    try {
      resolvedPath = await realpath(requestedPath);
    } catch {
      // Path doesn't exist, return error
      return c.json({ error: 'Path not found' }, 404);
    }

    // Security: ensure path is within home directory
    if (!resolvedPath.startsWith(`${resolvedHome}/`) && resolvedPath !== resolvedHome) {
      return c.json({ error: 'Access denied: path outside home directory' }, 403);
    }

    // List only directories
    const allFiles = await fileService.listDirectory(resolvedPath, homeDir);
    const directories: FileInfo[] = allFiles.filter(f => f.type === 'directory');

    // Get parent path (only if within home)
    let parentPath: string | null = null;
    const parent = join(resolvedPath, '..');
    try {
      const resolvedParent = await realpath(parent);
      if (resolvedParent.startsWith(resolvedHome) || resolvedParent === resolvedHome) {
        parentPath = resolvedParent;
      }
    } catch {
      // Ignore parent resolution errors
    }

    return c.json({
      path: resolvedPath,
      files: directories,
      parentPath,
    } as FileListResponse);
  } catch (error) {
    console.error('Browse error:', error);
    return c.json({ error: 'Failed to browse directory' }, 500);
  }
});

/**
 * POST /files/mkdir - Create a new directory
 * Body: { path: string }
 * Security: Only allows creation within home directory
 */
files.post('/mkdir', async (c) => {
  const body = await c.req.json<{ path: string }>();
  const requestedPath = body?.path;

  if (!requestedPath) {
    return c.json({ error: 'Missing path parameter' }, 400);
  }

  const homeDir = homedir();

  try {
    const resolvedHome = await realpath(homeDir);

    // Validate parent directory exists and is within home
    const parentDir = join(requestedPath, '..');
    let resolvedParent: string;

    try {
      resolvedParent = await realpath(parentDir);
    } catch {
      return c.json({ error: 'Parent directory not found' }, 404);
    }

    if (!resolvedParent.startsWith(`${resolvedHome}/`) && resolvedParent !== resolvedHome) {
      return c.json({ error: 'Access denied: path outside home directory' }, 403);
    }

    // Create directory
    await mkdir(requestedPath, { recursive: false });

    // Return the created path
    const resolvedPath = await realpath(requestedPath);
    return c.json({ path: resolvedPath, success: true });
  } catch (error) {
    if (error instanceof Error && error.message.includes('EEXIST')) {
      return c.json({ error: 'Directory already exists' }, 409);
    }
    console.error('Mkdir error:', error);
    return c.json({ error: 'Failed to create directory' }, 500);
  }
});

/**
 * GET /files/raw - Serve a file inline (for <img>/<video> rendering, etc.)
 * Query params:
 *   - path: File path
 *
 * Uses Bun.file() for streaming. No size limit. Content-Type inferred from
 * the file service's known mime mapping.
 */
files.get('/raw', async (c) => {
  const path = c.req.query('path');

  if (!path) {
    return c.json({ error: 'Missing path parameter' }, 400);
  }

  const base = await readBaseFor(path);
  if (!base) return c.json({ error: 'Access denied' }, 403);

  try {
    const validPath = await fileService.validatePath(path, base);
    if (!validPath) {
      return c.json({ error: 'Access denied' }, 403);
    }

    const stats = await stat(validPath);
    if (stats.isDirectory()) {
      return c.json({ error: 'Cannot serve a directory' }, 400);
    }

    const file = Bun.file(validPath);
    const mime = file.type || 'application/octet-stream';
    const totalSize = stats.size;

    // Support Range requests for video/audio seeking and progressive playback.
    // Validate and clamp: Bun.file().slice happily returns a BunFile whose
    // declared .size is the requested chunk but streams fewer bytes if the
    // range goes past EOF, so an un-clamped Content-Length would lie and
    // keep-alive clients would hang waiting for promised bytes.
    const rangeHeader = c.req.header('Range');
    if (rangeHeader) {
      const match = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
      if (match) {
        const start = Number.parseInt(match[1] as string, 10);
        const requestedEnd = match[2]
          ? Number.parseInt(match[2], 10)
          : totalSize - 1;
        const unsatisfiable =
          !Number.isFinite(start) ||
          !Number.isFinite(requestedEnd) ||
          start < 0 ||
          start >= totalSize ||
          start > requestedEnd;
        if (unsatisfiable) {
          return new Response(null, {
            status: 416,
            headers: {
              'Content-Range': `bytes */${totalSize}`,
              'Accept-Ranges': 'bytes',
            },
          });
        }
        const end = Math.min(requestedEnd, totalSize - 1);
        const chunkSize = end - start + 1;
        // Materialise the slice into an ArrayBuffer. Passing the BunFile slice
        // directly to Response makes Bun's HTTP layer fall back to chunked
        // encoding *and* stream the entire underlying file (the slice bound is
        // dropped at the transport layer), so Content-Length doesn't match the
        // body and the response is unusable for video seeking. Buffering the
        // chunk (capped at totalSize - start by the clamp above) gives Bun a
        // sized body it streams correctly.
        const chunk = await file.slice(start, end + 1).arrayBuffer();
        return new Response(chunk, {
          status: 206,
          headers: {
            'Content-Type': mime,
            'Content-Length': String(chunkSize),
            'Content-Range': `bytes ${start}-${end}/${totalSize}`,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, max-age=300',
          },
        });
      }
    }

    return new Response(file, {
      headers: {
        'Content-Type': mime,
        'Content-Length': String(totalSize),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=300',
      },
    });
  } catch (error) {
    console.error('Raw file error:', error);
    return c.json({ error: 'Failed to serve file' }, 500);
  }
});

/**
 * POST /files/ticket - A ticket for a media element's URL (`services/media-ticket.ts`)
 * Body: { url: string } - the raw URL it will fetch, this server's or a peer's
 */
files.post('/ticket', async (c) => {
  const body = await c.req.json<{ url?: unknown }>().catch(() => null);
  const ticket = typeof body?.url === 'string' ? issueMediaTicket(body.url) : null;
  if (!ticket) return c.json({ error: 'Not a file URL' }, 400);
  return c.json({ ticket });
});

/**
 * GET /files/download - Download a file as binary attachment (streamed)
 * Query params:
 *   - path: File path to download
 *
 * Uses Bun.file() which streams from disk — no size limit, low memory.
 */
files.get('/download', async (c) => {
  const path = c.req.query('path');

  if (!path) {
    return c.json({ error: 'Missing path parameter' }, 400);
  }

  const base = await readBaseFor(path);
  if (!base) return c.json({ error: 'Access denied' }, 403);

  try {
    const validPath = await fileService.validatePath(path, base);
    if (!validPath) {
      return c.json({ error: 'Access denied' }, 403);
    }

    const stats = await stat(validPath);
    if (stats.isDirectory()) {
      return c.json({ error: 'Cannot download a directory' }, 400);
    }

    const filename = basename(validPath);
    const asciiName = filename.replace(/[^\x20-\x7e]/g, '_');
    const encodedName = encodeURIComponent(filename);

    // Bun.file() returns a BunFile that streams from disk when used as a Response body.
    const file = Bun.file(validPath);
    return new Response(file, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(stats.size),
        'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error('Download error:', error);
    return c.json({ error: 'Failed to download file' }, 500);
  }
});

/**
 * POST /files/upload - Upload file(s) into a session-scoped directory
 * Body (multipart/form-data):
 *   - file: File(s) to upload (repeatable)
 *   - path: Destination directory
 *
 * Uses Bun.write() which streams from the incoming File — no size limit,
 * low memory.
 */
files.post('/upload', async (c) => {
  try {
    const formData = await c.req.formData();
    const destPath = formData.get('path');

    if (typeof destPath !== 'string') {
      return c.json({ error: 'Missing path' }, 400);
    }

    const base = await baseFor(destPath);
    if (!base) return c.json({ error: 'Access denied' }, 403);
    const validDir = await fileService.validatePath(destPath, base);
    if (!validDir) {
      return c.json({ error: 'Access denied' }, 403);
    }
    const dirStat = await stat(validDir);
    if (!dirStat.isDirectory()) {
      return c.json({ error: 'Destination is not a directory' }, 400);
    }

    const fileEntries = formData.getAll('file');
    if (fileEntries.length === 0) {
      return c.json({ error: 'No file provided' }, 400);
    }

    const saved: Array<{ name: string; size: number; path: string }> = [];
    for (const entry of fileEntries) {
      if (!(entry instanceof File)) continue;

      const safeName = basename(entry.name);
      if (!safeName || safeName === '.' || safeName === '..') {
        return c.json({ error: `Invalid filename: ${entry.name}` }, 400);
      }

      const targetPath = join(validDir, safeName);
      // Defense-in-depth against symlinks pointing outside the home directory.
      const validTarget = await fileService.validatePathWithParent(targetPath, base);
      if (!validTarget) {
        return c.json({ error: `Access denied for ${safeName}` }, 403);
      }

      // Bun.write accepts a File/Blob and streams it to disk.
      await Bun.write(validTarget, entry);
      saved.push({ name: safeName, size: entry.size, path: validTarget });
    }

    return c.json({ success: true, files: saved });
  } catch (error) {
    console.error('Upload error:', error);
    return c.json({ error: 'Failed to upload file' }, 500);
  }
});

function fileErrorResponse(c: Context, error: unknown, action: string) {
  if (error instanceof FileConflictError) {
    return c.json({ error: 'conflict', currentHash: error.currentHash }, 409);
  }
  const code = (error as NodeJS.ErrnoException)?.code;
  if (error instanceof Error && error.message.includes('Access denied')) {
    return c.json({ error: 'Access denied' }, 403);
  }
  if (code === 'ENOENT') return c.json({ error: 'Not found' }, 404);
  if (code === 'ENOTEMPTY' || code === 'EEXIST') return c.json({ error: 'Directory is not empty' }, 409);
  if (code === 'EACCES' || code === 'EPERM') return c.json({ error: 'Permission denied' }, 403);
  console.error(`File ${action} error:`, error);
  return c.json({ error: `Failed to ${action}` }, 500);
}

/**
 * POST /files/write - Save a text file
 * Body: { path, content, expectedHash } - expectedHash is the `hash` the file
 * was read with, or null to create a file that must not exist yet. 409 with
 * `currentHash` when the file on disk is no longer that one.
 */
files.post('/write', async (c) => {
  const body = await c.req.json<{ path?: string; content?: string; expectedHash?: string | null }>();
  if (typeof body?.path !== 'string' || typeof body.content !== 'string' || body.expectedHash === undefined) {
    return c.json({ error: 'Missing path, content or expectedHash' }, 400);
  }
  const base = await baseFor(body.path);
  if (!base) return c.json({ error: 'Access denied' }, 403);
  try {
    const result = await fileService.writeTextFile(body.path, body.content, body.expectedHash, base);
    return c.json({ success: true, ...result });
  } catch (error) {
    return fileErrorResponse(c, error, 'write file');
  }
});

/** POST /files/rename - Rename or move. Body: { from, to }; 409 if `to` exists. */
files.post('/rename', async (c) => {
  const body = await c.req.json<{ from?: string; to?: string }>();
  if (typeof body?.from !== 'string' || typeof body.to !== 'string') {
    return c.json({ error: 'Missing from or to' }, 400);
  }
  const base = await baseFor(body.from);
  if (!base || (await baseFor(body.to)) !== base) return c.json({ error: 'Access denied' }, 403);
  try {
    const path = await fileService.renamePath(body.from, body.to, base);
    return c.json({ success: true, path });
  } catch (error) {
    return fileErrorResponse(c, error, 'rename');
  }
});

/** POST /files/delete - Delete a file or an empty directory. Body: { path }. */
files.post('/delete', async (c) => {
  const body = await c.req.json<{ path?: string }>();
  if (typeof body?.path !== 'string') {
    return c.json({ error: 'Missing path' }, 400);
  }
  const base = await baseFor(body.path);
  if (!base) return c.json({ error: 'Access denied' }, 403);
  try {
    await fileService.deletePath(body.path, base);
    return c.json({ success: true });
  } catch (error) {
    return fileErrorResponse(c, error, 'delete');
  }
});
