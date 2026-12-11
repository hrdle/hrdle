/**
 * `YYYY-MM-DD` for a timestamp in the server's local time, not UTC.
 *
 * Deliberately not `toISOString().slice(0, 10)`: east of Greenwich that files
 * an evening's work under the following day, and west of it a morning's under
 * the previous one. The day meant here is the one on the wall.
 */
export function localDateKey(timestamp: number): string {
  const d = new Date(timestamp);
  const month = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

/**
 * Local midnight `n` days before the given time.
 *
 * Steps the date field rather than subtracting 86_400_000 per day, so a DST
 * boundary in the range does not drag every earlier bucket an hour across
 * midnight.
 */
export function startOfDayBefore(now: number, daysBack: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysBack);
  return d.getTime();
}
