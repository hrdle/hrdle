import { SnapshotReader } from './snapshot-reader';
import { CellScreen } from './cells';
import type { VtModule, VtScreen, VtTerminal } from './vt';

/**
 * A copy of one block's terminal, kept from its Rex data connection
 * (`rex.data.terminal.v1`): the snapshot the connection opens with, then every
 * byte of output, so reading the screen costs no call to Rex.
 *
 * The connection marks a resize in the output where it happened, as an APC
 * (`ESC _ rex1;<token>;{"type":"resize",...} ESC \`) carrying the token the
 * connection's WELCOME ends with; one with another token was written by the
 * program in the block and is only output.
 */

/**
 * History restored from the snapshot, newest first. The page scrolls back at
 * most `READ_CAP` rows (control-session.ts), so more would only cost memory.
 */
export const MIRROR_HISTORY_ROWS = 1000;

/**
 * The history kept as output goes on. Pages go whole, so this is set to keep
 * `MIRROR_HISTORY_ROWS` at the low point: measured, 4 MiB holds at least 1357
 * rows 300 columns wide, and the block's wasm memory stays near 5 MiB.
 */
export const MIRROR_SCROLLBACK_BYTES = 4 * 1024 * 1024;

const WELCOME = 0x81;
const APC_START = Buffer.from('\x1b_rex1;', 'latin1');
const ST = Buffer.from('\x1b\\', 'latin1');
/** An APC longer than this is not ours and is not waited for. */
const APC_MAX = 4096;

export class TerminalMirror {
  private term: VtTerminal | null = null;
  private reader: SnapshotReader | null = null;
  private token: string | null = null;
  private carry: Buffer | null = null;
  private failed = false;
  private cellScreen: CellScreen | null = null;

  constructor(private readonly vt: VtModule) {}

  /** True once the snapshot is restored and the copy follows Rex. */
  get ready(): boolean {
    return this.term !== null && !this.failed;
  }

  /**
   * One message from the data connection. Returns the terminal output it
   * carried, which is the whole message once the snapshot is behind it.
   */
  push(message: Buffer): Buffer | null {
    if (this.token === null && message[0] === WELCOME && message.length >= 32) {
      this.token = message.readBigUInt64LE(24).toString();
      return null;
    }
    if (this.term === null && !this.failed) {
      if (!this.reader) {
        if (!SnapshotReader.isStart(message)) {
          // Nothing to start from: the copy cannot be trusted, so it stays off.
          this.fail('the data connection did not open with a snapshot');
          return message;
        }
        this.reader = new SnapshotReader();
      }
      const progress = this.reader.push(message);
      if (!progress.snapshot) return null;
      this.reader = null;
      try {
        this.term = this.vt.restore(progress.snapshot, MIRROR_HISTORY_ROWS, MIRROR_SCROLLBACK_BYTES);
      } catch (err) {
        this.fail(`could not restore the snapshot: ${(err as Error).message}`);
      }
      const rest = progress.rest ? Buffer.from(progress.rest) : null;
      if (rest) this.write(rest);
      return rest;
    }
    this.write(message);
    return message;
  }

  private fail(why: string): void {
    if (this.failed) return;
    this.failed = true;
    console.warn(`[terminal-mirror] off for this block: ${why}`);
    this.term?.free();
    this.term = null;
    this.cellScreen = null;
  }

  private write(bytes: Buffer): void {
    if (!this.term) return;
    let data = this.carry ? Buffer.concat([this.carry, bytes]) : bytes;
    this.carry = null;
    for (;;) {
      const at = data.indexOf(APC_START);
      if (at < 0) break;
      const end = data.indexOf(ST, at + APC_START.length);
      if (end < 0) {
        if (data.length - at <= APC_MAX) {
          // Its end is in a later message, and the bytes after it must not
          // reach the terminal before the resize does.
          this.term.write(data.subarray(0, at));
          this.carry = Buffer.from(data.subarray(at));
          return;
        }
        break;
      }
      const stop = end + ST.length;
      this.term.write(data.subarray(0, stop));
      this.apply(data.subarray(at + APC_START.length, end).toString('utf8'));
      data = data.subarray(stop);
    }
    this.term.write(data);
  }

  private apply(body: string): void {
    const sep = body.indexOf(';');
    if (sep < 0 || body.slice(0, sep) !== this.token) return;
    let event: { type?: string; cols?: number; rows?: number };
    try {
      event = JSON.parse(body.slice(sep + 1));
    } catch {
      return;
    }
    if (event.type !== 'resize' || !event.cols || !event.rows || !this.term) return;
    try {
      this.term.resize(event.cols, event.rows);
    } catch (err) {
      this.fail(`could not resize: ${(err as Error).message}`);
    }
  }

  screen(): VtScreen | null {
    return this.term?.screen() ?? null;
  }

  /** The screen as cells, shared by every client drawing this block. */
  cells(): CellScreen | null {
    if (!this.term) return null;
    this.cellScreen ??= new CellScreen(this.term);
    return this.cellScreen;
  }

  /** History then screen, one row a line, as VT. */
  recent(): string | null {
    return this.term?.recent() ?? null;
  }

  get memoryBytes(): number {
    return this.term?.memoryBytes ?? 0;
  }

  dispose(): void {
    this.term?.free();
    this.term = null;
    this.cellScreen = null;
    this.reader = null;
    this.carry = null;
  }
}
