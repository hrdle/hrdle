import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type AgentProvider,
	type ConversationMessage,
	type ConversationPart,
	LOCAL_PEER_ID,
} from "../../../shared/types";
import { authFetch } from "../services/api";
import { NO_PARTS, receiveAbove, receivePart } from "../utils/thread-parts";

const API_BASE = import.meta.env.VITE_API_URL || "";

/** No request follows one still out, so one that never answers has to be given up on. */
const REQUEST_TIMEOUT_MS = 60_000;

interface UseThreadConversationOptions {
	/** Thread-based provider (codex, grok, ...) the thread id belongs to. */
	agent: AgentProvider | undefined;
	/** The agent's own session/thread id. */
	threadId: string | undefined | null;
	/** The peer whose agent this is. Its transcript is only on that machine,
	 *  so the request goes through the local hub's peer forwarding. */
	peerId?: string;
	enabled?: boolean;
	/** Refresh interval in ms. Default 5000. */
	pollIntervalMs?: number;
}

interface UseThreadConversationResult {
	messages: ConversationMessage[];
	/** Which reading of it `messages` are, absent before the first, and how many were put above that. */
	window?: object;
	above: number;
	/** The latest messages were said while this was being read, not before it was opened or during a gap. */
	live: boolean;
	isReady: boolean;
	/** The last request failed (a peer offline, the server down). An empty
	 *  list then means nothing was read, not that nothing was said. */
	failed: boolean;
	/** The directory the conversation ran in, when the server knows it. */
	cwd: string | undefined;
	/** Whether messages precede the first one held. */
	hasOlder: boolean;
	loadingOlder: boolean;
	/** Reads in the page above the first message held. */
	loadOlder: () => void;
	/** When the conversation was last read, whether or not it had changed. */
	lastReadAt: () => number;
}

/**
 * Polling-based conversation reader for thread-based agents (Codex, Grok).
 * These agents don't expose a hook/event stream, so the transcript is asked
 * for over HTTP: its end first, then every few seconds what changed since,
 * and the pages above as the reader scrolls to them. Only the active thread
 * for a session is fetched.
 */
export function useThreadConversation({
	agent,
	threadId,
	peerId,
	enabled = true,
	pollIntervalMs = 5000,
}: UseThreadConversationOptions): UseThreadConversationResult {
	const [parts, setParts] = useState(NO_PARTS);
	const [live, setLive] = useState(false);
	const [isReady, setIsReady] = useState(false);
	const [failed, setFailed] = useState(false);
	const [cwd, setCwd] = useState<string | undefined>(undefined);
	const [loadingOlder, setLoadingOlder] = useState(false);
	const loadOlderRef = useRef(() => {});
	const readAtRef = useRef(0);

	useEffect(() => {
		setParts(NO_PARTS);
		setIsReady(false);
		setFailed(false);
		setCwd(undefined);
		setLoadingOlder(false);
		loadOlderRef.current = () => {};
		readAtRef.current = 0;

		if (!enabled || !threadId || !agent) {
			return;
		}

		// Per-effect: a shared ref would let a late response from the previous
		// thread overwrite the new one's messages.
		let cancelled = false;
		let held = NO_PARTS;
		let request: AbortController | null = null;
		let wantsOlder = false;
		// A page that could not be read is asked for again after the next poll,
		// not at once: a list too short to scroll asks whenever it has settled.
		let olderResting = false;

		const ask = async (params: string) => {
			const controller = new AbortController();
			request = controller;
			const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
			try {
				const path =
					peerId && peerId !== LOCAL_PEER_ID
						? `/api/peers/${encodeURIComponent(peerId)}/conversations/${encodeURIComponent(threadId)}`
						: `/api/conversations/${encodeURIComponent(threadId)}`;
				const url = `${API_BASE}${path}?agent=${agent}&${params}`;
				const response = await authFetch(url, { cache: "no-store", signal: controller.signal });
				if (!response.ok) throw new Error(`status ${response.status}`);
				return (await response.json()) as ConversationPart & { cwd?: string };
			} finally {
				window.clearTimeout(timer);
				request = null;
			}
		};
		const hold = (next: typeof held) => {
			if (next === held) return;
			held = next;
			setParts(next);
		};

		const readOlder = async () => {
			const before = held.older;
			if (before === undefined || !held.cursor) return;
			const part = await ask(`before=${before}&cursor=${encodeURIComponent(held.cursor)}`);
			if (cancelled) return;
			if ("stale" in part) throw new Error("the transcript was replaced");
			hold(receiveAbove(held, before, part));
		};
		const refresh = async () => {
			olderResting = false;
			try {
				const part = await ask(held.cursor ? `since=${encodeURIComponent(held.cursor)}` : "page=1");
				if (cancelled) return;
				const next = receivePart(held, part);
				// A poll missed, or put off while the page was hidden, leaves a gap.
				if (next !== held) setLive(!("reset" in part) && Date.now() - readAtRef.current < pollIntervalMs * 3);
				hold(next);
				readAtRef.current = Date.now();
				if (typeof part.cwd === "string") setCwd(part.cwd);
				setFailed(false);
			} catch (err) {
				if (cancelled) return;
				setFailed(true);
				console.error(`Failed to fetch ${agent} conversation:`, err);
			} finally {
				if (!cancelled) setIsReady(true);
			}
		};

		// One request at a time: a slow answer is waited for, not asked again.
		let busy = false;
		const run = async (work: () => Promise<void>) => {
			if (busy) return;
			busy = true;
			try {
				await work();
				while (wantsOlder && !olderResting && !cancelled) {
					wantsOlder = false;
					try {
						await readOlder();
					} catch (err) {
						if (cancelled) return;
						wantsOlder = true;
						olderResting = true;
						console.error(`Failed to fetch older ${agent} messages:`, err);
					}
				}
			} finally {
				busy = false;
				if (!cancelled) setLoadingOlder(false);
			}
		};

		loadOlderRef.current = () => {
			if (held.older === undefined || olderResting) return;
			wantsOlder = true;
			setLoadingOlder(true);
			void run(async () => {});
		};
		void run(refresh);
		const id = window.setInterval(() => void run(refresh), pollIntervalMs);

		return () => {
			cancelled = true;
			loadOlderRef.current = () => {};
			request?.abort();
			window.clearInterval(id);
		};
	}, [agent, threadId, peerId, enabled, pollIntervalMs]);

	const messages = useMemo(() => (parts.above.length ? [...parts.above, ...parts.end] : parts.end), [parts]);
	const loadOlder = useCallback(() => loadOlderRef.current(), []);
	const lastReadAt = useCallback(() => readAtRef.current, []);

	return { messages, window: parts.window, above: parts.above.length, live, isReady, failed, cwd, hasOlder: parts.older !== undefined, loadingOlder, loadOlder, lastReadAt };
}
