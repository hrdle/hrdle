import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { LOCAL_PEER_ID } from "../../../../shared/types";
import { API_BASE, authFetch } from "../../services/api";
import { TranscribeError, VoiceInput } from "../../utils/voice-input";
import { openVoiceRecorder } from "../../utils/voice-recorder";

/** Under the 120s the server lets a request sit, and over one engine's 60s. */
const TRANSCRIBE_TIMEOUT_MS = 110_000;

/**
 * Transcribe on the server this page came from, whichever machine the pane is
 * on. Speech settings belong to the person rather than to the session, and the
 * hub's own are the ones they set: a peer may have no engine at all, or a
 * billed one. The cost is that a peer session's own vocabulary is not applied,
 * since it is stored on the peer.
 */
async function transcribe(
	wav: Uint8Array<ArrayBuffer>,
	signal: AbortSignal,
	sessionId: string,
	peerId: string | undefined,
): Promise<string> {
	const params = new URLSearchParams({ format: "wav", source: "chat" });
	if (!peerId || peerId === LOCAL_PEER_ID) params.set("session", sessionId);
	const res = await authFetch(
		`${API_BASE}/api/glasses/stt?${params}`,
		{
			method: "POST",
			headers: { "Content-Type": "application/octet-stream" },
			body: wav,
			signal,
		},
		TRANSCRIBE_TIMEOUT_MS,
	);
	if (!res.ok) {
		throw new TranscribeError(res.status === 503 ? "not-configured" : "transcribe-failed");
	}
	return ((await res.json()) as { text?: string }).text ?? "";
}

/**
 * Dictation into one pane's composer. `onText` gets the words once, to place
 * in the draft, and whether they came without a hand laid on anything.
 */
export function useVoiceInput(
	sessionId: string,
	blockId: string,
	peerId: string | undefined,
	onText: (text: string, handsFree: boolean) => void,
) {
	const latest = useRef({ sessionId, peerId, onText });
	latest.current = { sessionId, peerId, onText };
	const [voice] = useState(
		() =>
			new VoiceInput({
				openRecorder: openVoiceRecorder,
				transcribe: (wav, signal) =>
					transcribe(wav, signal, latest.current.sessionId, latest.current.peerId),
				onText: (text, handsFree) => latest.current.onText(text, handsFree),
				isHidden: () => document.visibilityState === "hidden",
			}),
	);
	const state = useSyncExternalStore(voice.subscribe, voice.getState);

	// The composer stays mounted across a switch of pane, so words spoken to
	// one agent would otherwise land in front of another.
	// A layout effect, so this is said before the composer stops its own count.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the target is the cue; nothing here reads it.
	useLayoutEffect(() => () => voice.leavePane(), [voice, sessionId, blockId, peerId]);

	useEffect(() => {
		const onVisibility = () => {
			if (document.visibilityState === "hidden") voice.leave();
		};
		const onPageHide = () => voice.leave();
		document.addEventListener("visibilitychange", onVisibility);
		window.addEventListener("pagehide", onPageHide);
		return () => {
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("pagehide", onPageHide);
		};
	}, [voice]);

	// A phone left to dim would lock mid-sentence and take the microphone with
	// it. A conversation keeps one lock throughout, so it cannot lock between two.
	const recording = state.status === "recording" || !!state.continuous;
	useEffect(() => {
		if (!recording || !navigator.wakeLock) return;
		let released = false;
		let lock: WakeLockSentinel | null = null;
		navigator.wakeLock
			.request("screen")
			.then((sentinel) => {
				if (released) void sentinel.release();
				else lock = sentinel;
			})
			.catch(() => {});
		return () => {
			released = true;
			void lock?.release();
		};
	}, [recording]);

	return { ...state, voice };
}
