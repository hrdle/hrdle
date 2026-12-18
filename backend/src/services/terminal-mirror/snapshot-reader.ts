/**
 * Cuts a libghostty-vt snapshot out of a byte stream that continues with the
 * terminal's output, as Rex's rex.data.terminal.v1 connection sends it: a
 * snapshot with a long scrollback arrives over many messages, and nothing
 * but the snapshot's own records says where it ends.
 *
 * The envelope is `GHOSTSNP` and a u16 version; then records, each a u16 tag,
 * a u32 payload length and a u32 CRC before the payload, until FINISH.
 * READY separates the screen as it is drawn from the history behind it, so a
 * page can be painted before the scrollback has arrived.
 */
const ENVELOPE = 10;
const HEADER = 10;
const TAG_READY = 5;
const TAG_FINISH = 6;

export interface SnapshotProgress {
  /** The whole snapshot, once FINISH has arrived. */
  snapshot?: Uint8Array;
  /** Output that followed the snapshot in the same message. */
  rest?: Uint8Array;
  /** Bytes up to and including READY, once it has arrived. */
  readyAt?: number;
}

export class SnapshotReader {
  private parts: Uint8Array[] = [];
  private length = 0;
  private pos = ENVELOPE;
  private ready: number | undefined;

  static isStart(b: Uint8Array): boolean {
    return b.length >= 8 && String.fromCharCode(...b.subarray(0, 8)) === 'GHOSTSNP';
  }

  push(chunk: Uint8Array): SnapshotProgress {
    this.parts.push(chunk);
    this.length += chunk.length;
    for (;;) {
      if (this.pos + HEADER > this.length) return { readyAt: this.ready };
      const head = this.slice(this.pos, HEADER);
      const dv = new DataView(head.buffer, head.byteOffset, HEADER);
      const tag = dv.getUint16(0, true);
      const len = dv.getUint32(2, true);
      if (this.pos + HEADER + len > this.length) return { readyAt: this.ready };
      this.pos += HEADER + len;
      if (tag === TAG_READY) this.ready = this.pos;
      if (tag === TAG_FINISH) {
        const all = this.slice(0, this.length);
        return {
          snapshot: all.subarray(0, this.pos),
          rest: this.pos < all.length ? all.subarray(this.pos) : undefined,
          readyAt: this.ready,
        };
      }
    }
  }

  private slice(from: number, n: number): Uint8Array {
    if (this.parts.length > 1) {
      const all = new Uint8Array(this.length);
      let o = 0;
      for (const p of this.parts) {
        all.set(p, o);
        o += p.length;
      }
      this.parts = [all];
    }
    return this.parts[0].subarray(from, from + n);
  }
}
