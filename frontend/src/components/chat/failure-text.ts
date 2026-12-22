import type { TFunction } from "i18next";

/**
 * What to say of a request to the pane that failed. One given up on for want of
 * an answer may have been carried out, so it is not called a failure.
 */
export function failureText(
	t: TFunction,
	err: unknown,
	failed: string | null,
	noAnswer = "conversation.noAnswer",
): string {
	if (err instanceof DOMException && err.name === "AbortError") return t(noAnswer);
	const reason = err instanceof Error ? err.message : String(err);
	return failed ? t(failed, { reason }) : reason;
}
