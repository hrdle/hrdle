/**
 * Seeded, so a failure in CI is the same failure here. To look further than CI
 * does: `RANDOM_SEED=7 RANDOM_CASES=400000 bun test <file>`.
 */
export function randomSource(seed = Number(process.env.RANDOM_SEED ?? 1)) {
  let state = seed >>> 0;
  const below = (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
  return { below, pick: <T>(xs: readonly T[]): T => xs[below(xs.length)] };
}

export const randomCases = (standard: number) => Number(process.env.RANDOM_CASES ?? standard);

/** Drops one step at a time for as long as what is left still fails the same way. */
export async function shrink<T>(steps: T[], stillFails: (steps: T[]) => Promise<boolean>): Promise<T[]> {
  let left = steps;
  for (let i = 0; i < left.length; ) {
    const fewer = left.filter((_, j) => j !== i);
    if (await stillFails(fewer)) {
      left = fewer;
      i = 0;
    } else i++;
  }
  return left;
}
