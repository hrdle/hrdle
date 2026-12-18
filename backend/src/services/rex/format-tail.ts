import type { RexClient } from './rex-client';

/** The most one `format` or `blob_read` reply carries; Rex lowers anything larger to this. */
export const FORMAT_PART_BYTES = 983040;

interface FormatPart {
  content?: string;
  id?: number;
  total?: number;
}

interface BlobPart {
  data?: string;
  eof?: boolean;
}

/**
 * A block's `format` output, cut to its last FORMAT_PART_BYTES at a line
 * break. The output is the whole scrollback then the screen, and once it
 * passes 1 MiB a plain call fails with too_large: the pane's screen then went
 * unread, and the page kept showing whatever it had last. Every caller wants
 * the end - the screen, and at most a thousand rows above it.
 */
export async function formatTail(
  rex: Pick<RexClient, 'blockCall'>,
  sessionId: string,
  blockId: string,
  args: Record<string, unknown>,
): Promise<string> {
  const first = await rex.blockCall<FormatPart>(sessionId, blockId, 'format', { ...args, max_bytes: FORMAT_PART_BYTES });
  if (!first.id) return first.content ?? '';
  const start = Math.max(0, (first.total ?? 0) - FORMAT_PART_BYTES);
  let offset = start;
  let text = '';
  for (;;) {
    const part = await rex.blockCall<BlobPart>(sessionId, blockId, 'blob_read', {
      id: first.id,
      offset,
      max_bytes: FORMAT_PART_BYTES,
    });
    const data = part.data ?? '';
    text += data;
    offset += Buffer.byteLength(data);
    if (part.eof || !data) break;
  }
  // The cut lands inside a row; that row is dropped whole.
  return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
}
