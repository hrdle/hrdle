/**
 * Whether a create was refused because the server does not know `shell` as a
 * value of `agent`. It answers "Invalid request" with the validation issues,
 * which says nothing to a person.
 */
export function refusesPlainShell(err: unknown): boolean {
	const details = (err as { data?: { details?: unknown } } | null)?.data?.details;
	return (
		Array.isArray(details) &&
		details.some((issue) => Array.isArray(issue?.path) && issue.path[0] === "agent")
	);
}
