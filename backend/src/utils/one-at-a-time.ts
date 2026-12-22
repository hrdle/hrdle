/** A run that has not ended by now is not waited for: one that hangs would hang everyone after it. */
const GIVE_UP_WAITING_MS = 15_000;

/**
 * `run`, never twice at once. Calls made during a run all get the one that
 * follows it, which starts after every one of them was made.
 */
export function oneAtATime<T>(run: () => Promise<T>, giveUpWaitingMs = GIVE_UP_WAITING_MS): () => Promise<T> {
  let current: Promise<T> | null = null;
  let next: Promise<T> | null = null;

  const start = (): Promise<T> => {
    const mine = run();
    current = mine;
    const ended = () => {
      if (current === mine) current = null;
    };
    mine.then(ended, ended);
    return mine;
  };

  return () => {
    if (!current) return start();
    if (next) return next;
    const before = current;
    next = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        before.then(() => {}, () => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, giveUpWaitingMs);
        }),
      ]);
      clearTimeout(timer);
      next = null;
      return start();
    })();
    return next;
  };
}
