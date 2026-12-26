import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { hasPanels, takesPrompt } from "../components/chat/takes-prompt";
import { useStopsAutoSend } from "../components/chat/useStopsAutoSend";
import { useVoiceInput } from "../components/chat/useVoiceInput";
import { useVoiceAutoSend } from "../hooks/useVoiceAutoSend";
import { AutoSend } from "../utils/auto-send";
import { showToast } from "../utils/toast";
import type { PaneLine } from "./PaneKeyboard";
import type { KeyboardPane } from "./word-candidates";

/**
 * Dictation into a pane, by the chat's settings and the chat's rules for what
 * may go by itself. A shell is never sent anything by itself: a command
 * misheard is a command run.
 */
export function usePaneDictation({
	line,
	sessionId = "",
	peerId,
	pane,
	composing,
}: {
	line: PaneLine;
	sessionId?: string;
	peerId?: string;
	pane?: KeyboardPane;
	/** A word is being composed on the keyboard, which the spoken ones would land in front of. */
	composing: () => boolean;
}) {
	const { t } = useTranslation();
	const setting = useVoiceAutoSend();
	const blockId = pane?.blockId ?? "";
	const agent = pane?.agent;
	const target = `${peerId ?? ""} ${sessionId} ${blockId}`;
	const latest = useRef({ target, agent, takes: () => Promise.resolve(false) });
	latest.current = { target, agent, takes: () => takesPrompt(sessionId, blockId, peerId, hasPanels(agent)) };
	const lineRef = useRef(line);
	lineRef.current = line;
	/** What the pane was given last and has not been sent. */
	const waiting = useRef<string | null>(null);
	/** The words for which the pane is being asked whether it takes any. */
	const asked = useRef<object | null>(null);
	const [asking, setAsking] = useState(false);

	const refuse = (words?: string) => {
		const ended = voice.getState().continuous;
		voice.takeOver(null);
		const why = t(ended ? "conversation.endedAsking" : "conversation.autoSendRefused");
		showToast({
			text: words ? `${why}\n${words}` : why,
			actions: words ? [{ label: t("conversation.voicePutIn"), run: () => lineRef.current.paste(words) }] : undefined,
		});
	};
	const refuseRef = useRef(refuse);
	refuseRef.current = refuse;

	const onText = async (text: string, handsFree: boolean) => {
		if (!handsFree || !agent || composing()) {
			line.paste(text);
			if (handsFree) voice.takeOver();
			return;
		}
		// Before they are put in, not only before Enter: a list of answers on the
		// screen would take them as keys.
		const mine = {};
		asked.current = mine;
		setAsking(true);
		const takes = await latest.current.takes();
		// The pane was changed meanwhile, and these are not the new one's.
		if (latest.current.target !== target) return;
		const untouched = asked.current === mine;
		asked.current = null;
		setAsking(false);
		if (!takes) return refuseRef.current(text);
		line.paste(text);
		if (!untouched) return;
		waiting.current = text;
		autoSend.start({ target, text });
	};
	const { status, notice, canRetry, continuous = false, voice } = useVoiceInput(sessionId, blockId, peerId, (text, handsFree) => void onText(text, handsFree));
	const [autoSend] = useState(
		() =>
			new AutoSend({
				current: () =>
					waiting.current === null || document.visibilityState === "hidden" ? null : { target: latest.current.target, text: waiting.current },
				takesPrompt: () => latest.current.takes(),
				send: () => {
					waiting.current = null;
					lineRef.current.target.lineBroken(true);
					lineRef.current.send("\r");
					voice.resume();
				},
				onStopped: voice.takeOver,
				onRefused: () => refuseRef.current(),
			}),
	);
	const sending = useSyncExternalStore(autoSend.subscribe, autoSend.getStatus);

	// A layout effect, as in the chat: the timer must not get in between.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the target is the cue; nothing here reads it.
	useLayoutEffect(
		() => () => {
			autoSend.stop();
			waiting.current = null;
			asked.current = null;
			setAsking(false);
		},
		[autoSend, target],
	);
	useStopsAutoSend(voice, autoSend, status === "transcribing" || asking || sending === "counting" || sending === "checking");
	useEffect(() => {
		if (!asking) return;
		const touched = () => {
			asked.current = null;
		};
		const touches = ["pointerdown", "keydown"] as const;
		for (const type of touches) window.addEventListener(type, touched, true);
		return () => {
			for (const type of touches) window.removeEventListener(type, touched, true);
		};
	}, [asking]);

	return {
		voice,
		status,
		notice,
		canRetry,
		continuous,
		/** `AutoSend`'s, and `checking` from the moment the words have come. */
		sending: asking ? ("checking" as const) : sending,
		stopSending: autoSend.stop,
		sendsItself: !!agent && voice.sendsItself(),
		start: () => void voice.start(setting.enabled ? setting.silenceMs : null, setting.continuous && !!agent),
	};
}
