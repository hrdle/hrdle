/**
 * The session an address names: its id, or a label that names exactly one
 * session. A label two sessions share is refused rather than guessed at, and
 * `ambiguous` says so, so the caller can tell that apart from a missing one.
 */
export function findSessionByAddress<T extends { id: string; name: string }>(
  sessions: T[],
  address: string,
): { session?: T; ambiguous: boolean } {
  const byId = sessions.find((s) => s.id === address);
  if (byId) return { session: byId, ambiguous: false };
  const named = sessions.filter((s) => s.name === address);
  if (named.length === 1) return { session: named[0], ambiguous: false };
  return { ambiguous: named.length > 1 };
}
