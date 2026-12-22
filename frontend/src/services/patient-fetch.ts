import { API_BASE, authFetch, fetchWithTimeout } from "./api";

const PROBE_EVERY_MS = 5_000;
const PROBE_TIMEOUT_MS = 5_000;
/** How long one request is waited for: its connection may be one that died as the VPN came up. */
const ATTEMPT_MS = 30_000;

/**
 * A request that may take the server long, waited for as long as the server
 * answers anything else. Rejects as a failed fetch does once it does not, or
 * when `signal` is aborted.
 */
export async function fetchWhileAnswering(
	url: string,
	signal: AbortSignal,
	{
		onAnswering,
		firstProbeMs,
		probeEveryMs = PROBE_EVERY_MS,
		probeTimeoutMs = PROBE_TIMEOUT_MS,
		attemptMs = ATTEMPT_MS,
	}: {
		/** The server answered something else while this was waited for. */
		onAnswering?: () => void;
		firstProbeMs?: number;
		probeEveryMs?: number;
		probeTimeoutMs?: number;
		attemptMs?: number;
	} = {},
): Promise<Response> {
	for (;;) {
		const attempt = new AbortController();
		const stop = () => attempt.abort();
		signal.addEventListener("abort", stop);
		let timer: ReturnType<typeof setTimeout> | undefined;
		let settled = false;
		const unanswered = new Promise<never>((_, reject) => {
			const probe = (afterMs: number) => {
				timer = setTimeout(() => {
					// Any status is an answer.
					fetchWithTimeout(`${API_BASE}/api/auth/required`, { signal: attempt.signal }, probeTimeoutMs).then(
						() => {
							if (settled) return;
							onAnswering?.();
							probe(probeEveryMs);
						},
						reject,
					);
				}, afterMs);
			};
			probe(firstProbeMs ?? probeEveryMs);
		});
		const started = Date.now();
		try {
			const response = await Promise.race([authFetch(url, { signal: attempt.signal }, attemptMs), unanswered]);
			settled = true;
			return response;
		} catch (err) {
			settled = true;
			const gaveUp = Date.now() - started >= attemptMs && err instanceof DOMException && err.name === "AbortError";
			attempt.abort();
			if (signal.aborted || !gaveUp) throw err;
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", stop);
		}
	}
}
