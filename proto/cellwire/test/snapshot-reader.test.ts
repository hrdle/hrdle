import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LibGhosttyVt, SnapshotReader } from '../src/server';

// The first message of a rex.data.terminal.v1 connection: a snapshot, and
// the output that followed it in the same message.
const first = new Uint8Array(readFileSync(path.join(import.meta.dir, '../../research/frames-b/0001.bin')));
const SNAPSHOT_BYTES = 1603;
const snap = first.subarray(0, SNAPSHOT_BYTES);
const vt = await LibGhosttyVt.load(readFileSync(path.join(import.meta.dir, '../wasm/ghostty-vt.wasm')));

describe('SnapshotReader', () => {
  test('finds the end of a snapshot split across messages, and the output after it', () => {
    const tail = new TextEncoder().encode('after');
    const stream = new Uint8Array(snap.length + tail.length);
    stream.set(snap);
    stream.set(tail, snap.length);
    const r = new SnapshotReader();
    expect(SnapshotReader.isStart(stream)).toBe(true);
    let done: ReturnType<SnapshotReader['push']> | null = null;
    for (let i = 0; i < stream.length && !done?.snapshot; i += 97) done = r.push(stream.subarray(i, Math.min(stream.length, i + 97)));
    expect(done?.snapshot?.length).toBe(snap.length);
    expect(new TextDecoder().decode(done?.rest)).toBe('after');
    expect(done?.readyAt).toBeGreaterThan(10);
  });

  test('output in the same message as the snapshot is handed back', () => {
    const p = new SnapshotReader().push(first);
    expect(p.snapshot?.length).toBe(SNAPSHOT_BYTES);
    expect(p.rest?.length).toBe(first.length - SNAPSHOT_BYTES);
  });

  test('the bytes up to READY restore the screen alone', () => {
    const p = new SnapshotReader().push(snap);
    const whole = vt.restore(snap);
    const screen = vt.restore(snap.subarray(0, p.readyAt), { historyRows: 0 });
    whole.sync();
    screen.sync();
    expect(screen.format('plain')).toBe(whole.format('plain'));
    expect(screen.cursor()).toEqual(whole.cursor());
    whole.free();
    screen.free();
  });
});
