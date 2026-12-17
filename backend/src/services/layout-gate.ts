/**
 * Holds layout readers back while a block is being moved.
 *
 * A move is several calls to Rex, and the arrangement between two of them is
 * one nobody asked for: a placeholder in the block's place, a session with no
 * window left. A control session that read it would drop the block from the
 * screen, or exit because every pane is gone.
 */
let closed: Promise<void> | null = null;
let generation = 0;

export async function withLayoutGate<T>(work: () => Promise<T>): Promise<T> {
  let open: () => void = () => {};
  closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  generation++;
  try {
    return await work();
  } finally {
    closed = null;
    generation++;
    open();
  }
}

const MAX_READS = 5;

/** A read that did not overlap a move: one that did is thrown away and made again. */
export async function readSettled<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    while (closed) await closed;
    const before = generation;
    try {
      const value = await read();
      if (generation === before || attempt >= MAX_READS) return value;
    } catch (err) {
      if (generation === before || attempt >= MAX_READS) throw err;
    }
  }
}
