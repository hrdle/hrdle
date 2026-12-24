import { createPortal, flushSync } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { authFetch } from "../../services/api";
import { loadInputHistory, pushInputHistory } from "../../utils/input-history";
import { uploadImage } from "../../utils/upload-image";
import { ModeChip, type ModeAgent } from "./ModeChip";
import { usePaneProgress } from "./usePaneProgress";
import { usePaneSuggestion } from "./usePaneSuggestion";
import { PanelCard } from "./PanelCard";
import { usePanePanel } from "./usePanePanel";
import { failureText } from "./failure-text";
import { paneUrl } from "./pane-url";
import { QuestionCard } from "./QuestionCard";
import {
	type PaletteEntry,
	SlashPalette,
	entrySigil,
	filterEntries,
	slashQuery,
	usePaneCommands,
} from "./SlashPalette";
import { usePaneQuestion } from "./usePaneQuestion";
import { AutoSend } from "../../utils/auto-send";
import { insertSpoken } from "../../utils/voice-audio";
import type { VoiceNotice } from "../../utils/voice-input";
import { isTouchDevice } from "../../utils/touch-device";
import { useVoiceAutoSend } from "../../hooks/useVoiceAutoSend";
import { AutoSendBar } from "./AutoSendBar";
import { ConversationStrip } from "./ConversationStrip";
import { draftKey, getDraft, subscribeDrafts, updateDraft, type Attachment, type ChatDraft, type SentPrompt } from "../../services/chat-drafts";
import { takesPrompt } from "./takes-prompt";
import { VoiceBar } from "./VoiceBar";
import { VoiceWave } from "./VoiceWave";
import { useVoiceInput } from "./useVoiceInput";
import { arrowsKey } from "../../keyboard/arrows-key";
import { moveCaret } from "../../keyboard/field";
import { useDockedKeyboard } from "../../keyboard/docked-host";
import { useSwipeAway } from "../../keyboard/put-away";
import { useFieldFocus, useSoftKeyboard } from "../../keyboard/setting";
import { usePaneWordSource } from "../../keyboard/word-candidates";
import { revealInField } from "../../keyboard/field-room";
import { CONVERSATION_MIN_PX, composerTextHeight } from "../../utils/composer-height";
import { fieldTarget } from "../../keyboard/key-target";
import { type KeyboardKeys, OwnKeyboardReturn, type RowKey, SoftKeyboard, WAITS_FOR_KEYBOARD } from "../../keyboard/SoftKeyboard";
import { Lamp } from "../Lamp";

const IMAGE_TYPES = "image/png,image/jpeg,image/gif,image/webp";

/** The visible height: the layout viewport keeps its height under the soft keyboard. */
function visibleHeight(): number {
	return window.visualViewport?.height ?? window.innerHeight;
}

interface ChatComposerProps {
	sessionId: string;
	blockId: string;
	peerId?: string;
	/** The conversation's directory, where `@` looks for files on Hrdle's keyboard. */
	cwd?: string;
	/** False while another pane beside this one is the one in use. */
	active?: boolean;
	/** The pane's agent is mid-turn. */
	working?: boolean;
	/** The pane's agent is waiting on the person. */
	waiting?: boolean;
	/** When the pane entered the state it is in (`statusSince`). */
	statusSince?: string;
	/**
	 * The pane's agent may be asking something its status does not report as
	 * `waiting_input`. Hermes draws its clarify panel inside a turn it keeps
	 * open, so its pane reads `processing` while it waits - and the question
	 * would never be read.
	 */
	mayAsk?: boolean;
	/** Background work Claude Code counts for the pane; a tap opens its task list. */
	background?: string[];
	/** The agent whose permission mode the composer can show and change. */
	modeAgent?: ModeAgent;
	/** The agent draws a progress line the server can read (Claude, Codex, Sakana, Antigravity). */
	showProgress?: boolean;
	/**
	 * The agent whose screens the composer looks for after a slash command:
	 * Claude Code's and Antigravity's panels and Codex's and Sakana's pickers answer on the screen rather than
	 * in the transcript.
	 */
	panelAgent?: "claude" | "codex" | "sakana" | "antigravity";
	/**
	 * A command the stop button sends instead of pressing Esc. Hermes's CLI
	 * stops a turn on `/stop`; Esc there only clears the draft, and its
	 * Ctrl+C exits Hermes when the turn has already ended.
	 */
	stopCommand?: string;
	/** Where the conversation is, for telling a prompt sent now from what is in it. */
	conversation: Pick<SentPrompt, "after" | "conversationId">;
	/** Called as a prompt goes from the box to the end of the conversation. */
	onSend?: () => void;
	/** Text to add to what is being written, from outside the composer. */
	insert?: { text: string; id: number } | null;
	/** Said once the text is in, so it is not added again on a remount. */
	onInsertApplied?: (id: number) => void;
}

/** How long the lamp takes to reach the send button once a dictated prompt has gone. */
const SENT_LAMP_MS = 900;

const VOICE_NOTICE_KEYS: Record<VoiceNotice, string> = {
	insecure: "conversation.voiceInsecure",
	unsupported: "conversation.voiceUnsupported",
	denied: "conversation.voiceDenied",
	"no-device": "conversation.voiceNoDevice",
	busy: "conversation.voiceBusy",
	failed: "conversation.voiceFailed",
	silent: "conversation.voiceSilent",
	"not-voice": "conversation.voiceNotVoice",
	"not-sent": "conversation.voiceNotSent",
	"ended-touch": "conversation.endedTouch",
	"ended-hidden": "conversation.endedHidden",
	"ended-pane": "conversation.endedPane",
	"ended-mic": "conversation.endedMic",
	"ended-limit": "conversation.endedLimit",
	"not-configured": "conversation.voiceNotConfigured",
	"transcribe-failed": "conversation.voiceTranscribeFailed",
};

/** Nothing went wrong: these say what did not happen, and why. */
const QUIET_NOTICES: ReadonlySet<VoiceNotice> = new Set([
	"silent",
	"not-voice",
	"not-sent",
	"ended-touch",
	"ended-hidden",
	"ended-pane",
	"ended-mic",
	"ended-limit",
]);

/** How long a stop stays pending when the status does not come back to say it worked. */
const STOP_PENDING_MS = 4000;

/** Tells the prompts sent from this page apart. */
let sentCount = 0;

/**
 * The chat view's input. Sends the same way the terminal's input bar does to
 * a person typing - Enter on an empty last line sends, so a newline is one
 * Enter and a send is two, which is what Japanese input needs to confirm a
 * conversion without sending it. Ctrl/Cmd+Enter sends at once.
 *
 * Images upload the moment they are picked or pasted, to the machine the pane
 * is on, and show as thumbnails until the prompt goes; the server pastes each
 * one into the pane ahead of the text.
 */
export function ChatComposer({
	sessionId,
	cwd,
	blockId,
	peerId,
	active = true,
	working = false,
	waiting = false,
	statusSince,
	mayAsk = false,
	background,
	modeAgent,
	panelAgent,
	showProgress = false,
	stopCommand,
	conversation,
	onSend,
	insert,
	onInsertApplied,
}: ChatComposerProps) {
	const { t } = useTranslation();
	const claude = modeAgent === "claude";
	const draftOf = draftKey(blockId, peerId);
	const { text, attachments, sent } = useSyncExternalStore(subscribeDrafts, () => getDraft(draftOf));
	const sending = sent?.some((p) => p.sending) ?? false;
	const shownDraftRef = useRef(draftOf);
	shownDraftRef.current = draftOf;
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const setText = useCallback(
		(next: string | ((was: string) => string)) =>
			updateDraft(draftOf, (d) => ({ text: typeof next === "function" ? next(d.text) : next })),
		[draftOf],
	);
	// Written down before anything else hears of it. A render that comes between
	// the browser changing the box and React's `onChange` writes the old value
	// back into it, and others listen on the box itself, ahead of React.
	useLayoutEffect(() => {
		const ta = textareaRef.current;
		if (!ta) return;
		const write = () => setText(ta.value);
		ta.addEventListener("input", write, { capture: true });
		return () => ta.removeEventListener("input", write, { capture: true });
	}, [setText]);
	const setAttachments = useCallback(
		(next: Attachment[] | ((was: Attachment[]) => Attachment[])) =>
			updateDraft(draftOf, (d) => ({ attachments: typeof next === "function" ? next(d.attachments) : next })),
		[draftOf],
	);
	// The composer can be showing another block by the time an answer comes.
	const [failure, setFailure] = useState<{ of: string; text: string } | null>(null);
	const error = failure?.of === draftOf ? failure.text : null;
	const setError = (text: string | null) =>
		setFailure((was) => (text !== null ? { of: draftOf, text } : was?.of === draftOf ? null : was));
	const [history, setHistory] = useState<string[]>(loadInputHistory);
	const [showHistory, setShowHistory] = useState(false);
	const softKeyboard = useSoftKeyboard(textareaRef);
	const keyTarget = useMemo(() => fieldTarget(textareaRef), []);
	const keyboardKeys = useRef<KeyboardKeys | null>(null);
	/** Words typed on Hrdle's keyboard are waiting on their conversion, not in the box yet. */
	const [wordsComing, setWordsComing] = useState(false);
	// `/` is the palette's here; the band offers only files.
	const words = usePaneWordSource({ sessionId, blockId, peerId, cwd, slash: false, quick: false });
	// Hrdle's keyboard stands where the system's would, so it is up only while
	// the box has the focus, as the system's is.
	const { focused: fieldFocused, onFocus: onFieldFocus, onBlur: onFieldBlur, leave: leaveField } = useFieldFocus(textareaRef);
	// Over the panes, where the terminal's sits, on a screen that places it so.
	const ownKeyboardUp = fieldFocused && softKeyboard.active;
	const dockedKeyboard = useDockedKeyboard(ownKeyboardUp);
	useSwipeAway(ownKeyboardUp, () => textareaRef.current, leaveField);
	// What the clear button took out, kept until something else is written.
	const [cleared, setCleared] = useState<string | null>(null);
	useEffect(() => {
		if (text) setCleared(null);
	}, [text]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the key is the cue; nothing here reads it.
	useEffect(() => setCleared(null), [draftOf]);

	// Added to the draft rather than replacing it: several files are attached
	// one at a time, and a half-written prompt is not to be thrown away. The
	// text stays pending until a composer takes it - on a phone the chat is
	// unmounted while the file viewer is up, and this one mounts after it was
	// sent - and is cleared once taken, so a remount does not add it again.
	const appliedInsertRef = useRef(0);
	useEffect(() => {
		if (!insert || insert.id === appliedInsertRef.current) return;
		appliedInsertRef.current = insert.id;
		setText((prev) =>
			!prev ? insert.text : /\s$/.test(prev) ? prev + insert.text : `${prev} ${insert.text}`,
		);
		onInsertApplied?.(insert.id);
		requestAnimationFrame(() => {
			const ta = textareaRef.current;
			if (!ta) return;
			ta.focus();
			ta.setSelectionRange(ta.value.length, ta.value.length);
		});
	}, [insert, onInsertApplied, setText]);

	// Where the next spoken words go. Kept apart from the textarea's own
	// selection, which a value set from here moves to the end.
	const caretRef = useRef<number | null>(null);
	const placeCaretRef = useRef<number | null>(null);
	const composingRef = useRef(false);
	const heldSpeechRef = useRef<string | null>(null);
	const heldPutBackRef = useRef<(() => void) | null>(null);
	const endComposition = () => {
		composingRef.current = false;
		heldPutBackRef.current?.();
		heldPutBackRef.current = null;
	};
	// Gone from the screen mid-conversion, the box hears no end of it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the key is the cue; nothing here reads it.
	useEffect(() => endComposition, [draftOf]);
	const addSpoken = (spoken: string, handsFree: boolean) => {
		// Writing the value mid-conversion breaks the IME's composition.
		if (composingRef.current) {
			heldSpeechRef.current = (heldSpeechRef.current ?? "") + spoken;
			voice.takeOver();
			return;
		}
		const draft = textareaRef.current?.value ?? text;
		const next = insertSpoken(draft, caretRef.current ?? draft.length, spoken);
		caretRef.current = next.caret;
		placeCaretRef.current = next.caret;
		setText(next.text);
		if (!handsFree) return;
		if (mayBeAsking) refuseAutoSend();
		else autoSend.start({ target, text: next.text });
	};
	const {
		status: voiceStatus,
		notice: voiceNotice,
		canRetry: voiceCanRetry,
		continuous = false,
		voice,
	} = useVoiceInput(sessionId, blockId, peerId, addSpoken);
	// Once the words are in the draft they are the draft's, microphone or not.
	const speaking = voiceStatus !== "idle" && voiceStatus !== "holding";
	useEffect(() => {
		if (!active && continuous) voice.takeOver("ended-pane");
	}, [active, continuous, voice]);

	const autoSetting = useVoiceAutoSend();
	const target = `${peerId ?? ""} ${sessionId} ${blockId}`;
	const [autoSendRefused, setAutoSendRefused] = useState<false | "draft" | "conversation">(false);
	// What comes after a question is for the person to start: words kept back
	// from it must not go out by themselves once it is answered.
	const refuseAutoSend = () => {
		setAutoSendRefused(voice.getState().continuous ? "conversation" : "draft");
		voice.takeOver(null);
	};
	// Read at the moment of sending, seconds after the render that started it.
	const latest = useRef({
		draft: () => null as string | null,
		takesPrompt: () => Promise.resolve(false),
		send: (_: string) => {},
		target,
	});
	latest.current.target = target;
	const [autoSend] = useState(
		() =>
			new AutoSend({
				current: () => {
					const text = latest.current.draft();
					return text === null ? null : { target: latest.current.target, text };
				},
				takesPrompt: () => latest.current.takesPrompt(),
				send: ({ text }) => latest.current.send(text),
				onStopped: voice.takeOver,
				onRefused: refuseAutoSend,
			}),
	);
	const autoSendStatus = useSyncExternalStore(autoSend.subscribe, autoSend.getStatus);
	const autoSending = autoSendStatus !== "idle";
	/** Counts the dictated prompts that went, so each runs its own lamp to the button. */
	const [sentRun, setSentRun] = useState(0);

	// A layout effect: the timer must not get in between the pane changing on
	// screen and the count for the one before it being stopped.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the target is the cue; nothing here reads it.
	useLayoutEffect(
		() => () => {
			autoSend.stop();
			setAutoSendRefused(false);
			setSentRun(0);
		},
		[autoSend, target],
	);

	// From the end of the recording, not of the transcription: a tap on the stop
	// button can land just after it stopped by itself.
	const untouched =
		voiceStatus === "transcribing" ||
		autoSendStatus === "counting" ||
		autoSendStatus === "checking";
	useEffect(() => {
		if (!untouched) return;
		const stop = () => {
			voice.takeOver();
			autoSend.stop();
		};
		const onVisibility = () => {
			if (document.visibilityState === "hidden") stop();
		};
		// Capture, so nothing under the finger can keep it from being heard.
		const touches = ["pointerdown", "keydown", "beforeinput", "wheel"] as const;
		for (const type of touches) window.addEventListener(type, stop, { capture: true, passive: true });
		window.addEventListener("pagehide", stop);
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			for (const type of touches) window.removeEventListener(type, stop, { capture: true });
			window.removeEventListener("pagehide", stop);
			document.removeEventListener("visibilitychange", onVisibility);
		};
	}, [voice, autoSend, untouched]);

	// While speaking only the draft counts: the chat above is there to be read.
	const takeOver = (e: React.SyntheticEvent) => {
		if (speaking && e.target === textareaRef.current) voice.takeOver();
	};
	const clearOrRestore = () => {
		// A conversion under way is ended first: it would write itself back.
		if (composingRef.current) textareaRef.current?.blur();
		heldSpeechRef.current = null;
		const next = text ? "" : (cleared ?? "");
		setCleared(text || null);
		setText(next);
		caretRef.current = next.length;
		placeCaretRef.current = next.length;
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: text is the cue that the value has been written.
	useLayoutEffect(() => {
		const ta = textareaRef.current;
		const caret = placeCaretRef.current;
		placeCaretRef.current = null;
		// Only where the person is already writing: Safari focuses a field whose
		// selection is set, which would bring up the phone's keyboard.
		if (ta && caret !== null && document.activeElement === ta) ta.setSelectionRange(caret, caret);
	}, [text]);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [menuOpen, setMenuOpen] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const [tall, setTall] = useState(false);
	const [viewHeight, setViewHeight] = useState(visibleHeight);
	const menuRef = useRef<HTMLDivElement>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const fieldRowRef = useRef<HTMLDivElement>(null);
	const [noSwipeRoom, setNoSwipeRoom] = useState(false);
	const [room, setRoom] = useState(0);
	const [atScreenEdge, setAtScreenEdge] = useState(false);

	useEffect(() => {
		if (!menuOpen) return;
		const close = (e: PointerEvent) => {
			if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
		};
		document.addEventListener("pointerdown", close);
		return () => document.removeEventListener("pointerdown", close);
	}, [menuOpen]);

	useEffect(() => {
		const update = () => setViewHeight(visibleHeight());
		window.visualViewport?.addEventListener("resize", update);
		window.addEventListener("resize", update);
		return () => {
			window.visualViewport?.removeEventListener("resize", update);
			window.removeEventListener("resize", update);
		};
	}, []);

	/**
	 * The chat's height less all of the composer but the row the text is in: a
	 * question, a panel or the keyboard in it take from the same height.
	 */
	const roomForText = useCallback(() => {
		const root = rootRef.current;
		const row = fieldRowRef.current;
		if (!root?.parentElement || !row) return 0;
		return root.parentElement.clientHeight - (root.offsetHeight - row.offsetHeight);
	}, []);

	// Sized from what the text measures as wrapped: Japanese is mostly written
	// without newlines, so a row count taken from them leaves a long prompt one
	// line tall with its start scrolled out of sight.
	// biome-ignore lint/correctness/useExhaustiveDependencies: text, tall and room are cues to re-measure; none is read here.
	useLayoutEffect(() => {
		const ta = textareaRef.current;
		if (!ta) return;
		if (expanded) {
			ta.style.height = "";
			return;
		}
		// Its room is held meanwhile: given to the chat even for a moment, the
		// browser moves a chat at its end to fit it, and leaves it short of the end.
		const holder = ta.parentElement;
		if (holder) holder.style.minHeight = `${holder.offsetHeight}px`;
		ta.style.height = "auto";
		const full = ta.scrollHeight;
		const style = getComputedStyle(ta);
		const line = Number.parseFloat(style.lineHeight) || 26;
		const height = composerTextHeight({
			full,
			line,
			padding: Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom),
			view: viewHeight,
			room: roomForText(),
		});
		ta.style.height = `${height}px`;
		if (holder) holder.style.minHeight = "";
		setTall(full > line * 3.5 || full > height);
		if (height < full && document.activeElement === ta) revealInField(ta);
		// `tall` is a dependency because the expand control it brings in narrows
		// the text, which wraps it onto more lines than were just measured.
	}, [text, expanded, viewHeight, tall, room, roomForText]);

	// A low screen may leave little of the conversation above the composer, or none.
	useEffect(() => {
		const root = rootRef.current;
		const view = root?.offsetParent;
		if (!root || !view) return;
		const measure = () => {
			// Expanded, the composer covers the chat, and nothing is to be shared.
			if (getComputedStyle(root).position !== "absolute") setRoom(roomForText());
			setNoSwipeRoom(root.offsetTop < CONVERSATION_MIN_PX);
			// Not above a pane or the system's keyboard. Above a docked keyboard it
			// stays as it was: where it is once that keyboard goes.
			if (!root.closest("[data-keyboard-below]")) {
				setAtScreenEdge(window.innerHeight - root.getBoundingClientRect().bottom < 1);
			}
		};
		// Rendered at once, before the frame is painted. Left waiting, the render
		// is carried out as the next typing arrives and before it is read, and
		// writes the text from before it back into the field.
		const ro = new ResizeObserver(() => flushSync(measure));
		ro.observe(root);
		ro.observe(view);
		return () => ro.disconnect();
	}, [roomForText]);

	const attach = (files: Iterable<File>) => {
		for (const file of files) {
			if (!file.type.startsWith("image/")) continue;
			const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
			setAttachments((prev) => [
				...prev,
				{ key, previewUrl: URL.createObjectURL(file), mediaType: file.type },
			]);
			void uploadImage(file, peerId).then((result) => {
				setAttachments((prev) =>
					prev.map((a) =>
						a.key === key
							? result.ok
								? { ...a, path: result.path, filename: result.filename }
								: { ...a, error: result.error ?? "upload failed" }
							: a,
					),
				);
			});
		}
	};

	const detach = (key: string) => {
		setAttachments((prev) => {
			const gone = prev.find((a) => a.key === key);
			if (gone) URL.revokeObjectURL(gone.previewUrl);
			return prev.filter((a) => a.key !== key);
		});
	};

	const {
		question,
		answer,
		busy: answering,
		error: answerError,
	} = usePaneQuestion(sessionId, blockId, peerId, waiting || mayAsk);
	const [cancelling, setCancelling] = useState(false);
	const [cancelError, setCancelError] = useState<string | null>(null);
	// The card stays up until the next read after Esc; pressing again there
	// would land on whatever the pane does next.
	const [cancelledId, setCancelledId] = useState<string | null>(null);
	const questionId = question?.questionId;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a failure belongs to the question it was pressed on
	useEffect(() => setCancelError(null), [questionId]);
	// Ids are made from the question's content, so the same question asked
	// again after an Esc comes back under the same id: the hold ends when
	// the card goes, or after a while if Esc went through and nothing closed.
	useEffect(() => {
		if (!questionId) setCancelledId(null);
	}, [questionId]);
	useEffect(() => {
		if (!cancelledId) return;
		const timer = setTimeout(() => setCancelledId(null), STOP_PENDING_MS);
		return () => clearTimeout(timer);
	}, [cancelledId]);
	// Esc takes Claude Code's question or permission prompt down. Other agents'
	// pickers are not known to close on it, so they get no button.
	const cancelQuestion =
		question?.agent === "claude"
			? async () => {
					const id = questionId ?? null;
					setCancelling(true);
					setCancelError(null);
					try {
						const res = await authFetch(paneUrl(sessionId, blockId, peerId, "keys"), {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({ keys: ["esc"] }),
						});
						if (!res.ok) {
							const data = await res.json().catch(() => ({}));
							throw new Error(data.error || `status ${res.status}`);
						}
						setCancelledId(id);
					} catch (err) {
						setCancelError(failureText(t, err, "conversation.questionCancelFailed"));
					} finally {
						setCancelling(false);
					}
				}
			: undefined;
	// While a single-choice question with a free-text row is up, what is
	// written answers it rather than going in as a prompt: typed into the
	// picker, a prompt's keys would move the selection instead.
	const freeTextOption =
		question && !question.multiSelect
			? question.options.find((o) => o.freeText)
			: undefined;

	const panel = usePanePanel(sessionId, blockId, peerId);
	const { suggestion, clear: clearSuggestion } = usePaneSuggestion(
		sessionId,
		blockId,
		peerId,
		claude && !working && !waiting && !question,
	);
	const promptRefusal = async (res: Response): Promise<Error> => {
		const data = await res.json().catch(() => ({}));
		return new Error(
			data.code === "agent-blocked"
				? t("conversation.composerAgentBlocked")
				: data.error || `status ${res.status}`,
		);
	};
	const openTasks = async () => {
		setError(null);
		try {
			// `/tasks` rather than the footer's down arrow: the arrow only opens
			// the list from an empty input box, and walks prompt history otherwise.
			const res = await authFetch(paneUrl(sessionId, blockId, peerId, "prompt"), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: "/tasks", images: [] }),
			});
			if (!res.ok) throw await promptRefusal(res);
			panel.watch();
		} catch (err) {
			setError(failureText(t, err, "conversation.composerSendFailed"));
		}
	};
	const progress = usePaneProgress(sessionId, blockId, peerId, showProgress && working);
	const offerSuggestion =
		suggestion !== null && !sending && text.length === 0 && attachments.length === 0 && !expanded;
	const acceptSuggestion = () => {
		if (!suggestion) return;
		setText(suggestion);
		textareaRef.current?.focus();
	};

	const mayBeAsking = waiting || mayAsk || question !== null || panel.lines !== null;
	useEffect(() => {
		if (mayBeAsking) autoSend.refuse();
	}, [autoSend, mayBeAsking]);

	const query = slashQuery(text);
	const allCommands = usePaneCommands(sessionId, blockId, peerId, query !== null, claude);
	const [paletteDismissed, setPaletteDismissed] = useState<string | null>(null);
	const [activeEntry, setActiveEntry] = useState(0);
	const paletteEntries =
		query !== null && paletteDismissed !== text ? filterEntries(allCommands, query) : [];
	const paletteOpen = paletteEntries.length > 0;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the highlight starts over with each keystroke
	useEffect(() => setActiveEntry(0), [query?.sigil, query?.word]);

	const pickEntry = (entry: PaletteEntry) => {
		setText(`${entrySigil(entry)}${entry.name} `);
		textareaRef.current?.focus();
	};

	const uploading = attachments.some((a) => !a.path && !a.error);
	const images = attachments.flatMap((a) => (a.path ? [a.path] : []));
	const freeToSend = !sending && !uploading && !speaking;
	const canSend = freeToSend && (text.trim().length > 0 || images.length > 0);
	// Something written while the agent works is sent, and Claude Code queues
	// it; only an empty composer turns send into stop.
	// Not while one is on its way: a second touch where send was would stop the agent.
	const showStop = working && !sending && !wordsComing && text.length === 0 && attachments.length === 0;
	const [stopping, setStopping] = useState(false);

	useEffect(() => {
		if (!stopping) return;
		if (!working) {
			setStopping(false);
			return;
		}
		const timer = setTimeout(() => setStopping(false), STOP_PENDING_MS);
		return () => clearTimeout(timer);
	}, [stopping, working]);

	const stop = async () => {
		setStopping(true);
		setError(null);
		try {
			const res = stopCommand
				? await authFetch(paneUrl(sessionId, blockId, peerId, "prompt"), {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ text: stopCommand, images: [] }),
					})
				: await authFetch(paneUrl(sessionId, blockId, peerId, "keys"), {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ keys: ["esc"] }),
					});
			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				throw new Error(data.error || `status ${res.status}`);
			}
		} catch (err) {
			setStopping(false);
			setError(failureText(t, err, "conversation.composerStopFailed"));
		}
	};

	/**
	 * Moves what is being sent from the box to the end of the conversation, so
	 * that what is written from here on is the next prompt and nothing touches it
	 * when the answer comes.
	 */
	const takeOut = (raw: string, prompt: string) => {
		const ta = textareaRef.current;
		// A conversion under way is ended first: it would write itself back.
		if (composingRef.current && ta) {
			const focused = document.activeElement === ta;
			ta.blur();
			if (focused) ta.focus();
		}
		const key = ++sentCount;
		updateDraft(draftOf, (d) => ({
			text: d.text.startsWith(raw) ? d.text.slice(raw.length) : "",
			attachments: d.attachments.filter((a) => !attachments.includes(a)),
			sent: [
				...(d.sent ?? []),
				{
					key,
					text: prompt,
					images: attachments.flatMap((a) =>
						a.path && a.filename ? [{ mediaType: a.mediaType, filename: a.filename }] : [],
					),
					sending: true,
					at: Date.now(),
					...conversation,
				},
			],
		}));
		caretRef.current = getDraft(draftOf).text.length;
		onSend?.();

		const mark = (as: Partial<SentPrompt>) =>
			updateDraft(draftOf, (d) => ({ sent: d.sent?.map((p) => (p.key === key ? { ...p, ...as } : p)) }));
		const others = (d: ChatDraft) => d.sent?.filter((p) => p.key !== key);
		const putBack = () => {
			const typed = getDraft(draftOf).text;
			const lead = typed ? `${raw.replace(/\n+$/, "")}\n` : raw;
			const field = textareaRef.current;
			if (field && shownDraftRef.current === draftOf) {
				const caret = lead.length + (placeCaretRef.current ?? field.selectionEnd);
				caretRef.current = caret;
				placeCaretRef.current = caret;
			}
			updateDraft(draftOf, (d) => ({
				text: lead + d.text,
				attachments: [...attachments, ...d.attachments],
				sent: others(d),
			}));
		};
		return {
			/** The server has it; it stays as sent until the transcript shows it. */
			settle: () => mark({ sending: false }),
			/** The server has it, and no transcript will show it as a prompt. */
			withdraw: () => updateDraft(draftOf, (d) => ({ sent: others(d) })),
			/** The transcript has it for certain, whatever became of the answer. */
			isRecorded: () => getDraft(draftOf).sent?.find((p) => p.key === key)?.recorded === "certain",
			/** It did not go: back in the box, in front of what was written since. */
			putBack: () => {
				if (composingRef.current && shownDraftRef.current === draftOf) {
					mark({ sending: false, returning: true });
					heldPutBackRef.current = putBack;
				} else putBack();
			},
		};
	};

	// Back to the box for the next prompt, except where that would raise a
	// keyboard nobody asked for. Sent with Enter, the box never lost focus.
	const refocus = () => {
		if (!isTouchDevice()) textareaRef.current?.focus();
	};

	/** Answers whether it went. */
	const send = async (raw: string): Promise<boolean> => {
		const prompt = raw.replace(/\n+$/, "");
		if (!canSend) return false;
		if (freeTextOption && prompt.trim() && images.length === 0) {
			const taken = takeOut(raw, prompt);
			const ok = await answer([freeTextOption.index], prompt);
			if (ok) {
				taken.withdraw();
				setHistory((prev) => pushInputHistory(prev, prompt));
				setExpanded(false);
			} else taken.putBack();
			return ok;
		}
		setError(null);
		setAutoSendRefused(false);
		clearSuggestion();
		const taken = takeOut(raw, prompt);
		let refused = false;
		try {
			const res = await authFetch(paneUrl(sessionId, blockId, peerId, "prompt"), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text: prompt, images }),
			});
			refused = !res.ok;
			if (!res.ok) throw await promptRefusal(res);
		} catch (err) {
			// Refused, it is put back whatever the transcript says. An answer can be
			// lost on the way of a prompt that went, and put back it would be sent
			// twice; but where that is not certain, twice is better than not at all.
			if (refused || !taken.isRecorded()) {
				taken.putBack();
				setError(failureText(t, err, "conversation.composerSendFailed", "conversation.composerNoAnswer"));
				refocus();
				return false;
			}
		}
		taken.settle();
		if (prompt.trim()) setHistory((prev) => pushInputHistory(prev, prompt));
		// Claude Code's `/usage`, `/model` and the like answer with a panel on
		// the screen rather than in the transcript, and so do Codex's pickers.
		// The server reads each by its own agent's drawing.
		if (panelAgent && prompt.startsWith("/")) panel.watch();
		for (const a of attachments) URL.revokeObjectURL(a.previewUrl);
		setShowHistory(false);
		setExpanded(false);
		if (!voiceCanRetry) voice.dismiss();
		refocus();
		return true;
	};

	latest.current.draft = () =>
		canSend && !composingRef.current && document.visibilityState !== "hidden" ? text : null;
	latest.current.takesPrompt = async () =>
		!mayBeAsking && (await takesPrompt(sessionId, blockId, peerId, panelAgent !== undefined));
	// Only once the server has taken it: a failed send keeps its words and shows no light.
	// The composer outlives a switch of pane, and the light must not run over one
	// that was never sent anything.
	latest.current.send = (draft) => {
		const sentTo = latest.current.target;
		void send(draft).then((sent) => {
			if (!sent) return voice.takeOver(null);
			if (latest.current.target === sentTo) setSentRun((n) => n + 1);
			voice.resume();
		});
	};

	const sendBox = useRef(() => {});
	sendBox.current = () => {
		void send(textareaRef.current?.value ?? text);
		leaveField();
	};

	const submitFromKeyboard = () => {
		if (paletteOpen) {
			const entry = paletteEntries[Math.min(activeEntry, paletteEntries.length - 1)];
			if (entry) pickEntry(entry);
			return;
		}
		void send(textareaRef.current?.value ?? text);
	};

	const sideKeys: RowKey[] = [
		arrowsKey(
			t("softKeyboard.arrows"),
			{
				left: { onPress: () => textareaRef.current && moveCaret(textareaRef.current, -1) },
				up: {
					onPress: () =>
						paletteOpen && setActiveEntry((i) => (i + paletteEntries.length - 1) % paletteEntries.length),
				},
				right: { onPress: () => textareaRef.current && moveCaret(textareaRef.current, 1) },
				down: { onPress: () => paletteOpen && setActiveEntry((i) => (i + 1) % paletteEntries.length) },
			},
			() => textareaRef.current?.closest("[data-testid='chat-composer']") ?? null,
		),
		{
			id: "esc",
			label: "Esc",
			onPress: () => {
				if (speaking) voice.cancel();
				else if (paletteOpen) setPaletteDismissed(text);
				else void stop();
			},
		},
		{ id: "tab", label: "Tab", onPress: () => offerSuggestion && acceptSuggestion() },
	];

	const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Escape" && speaking && !e.nativeEvent.isComposing) {
			e.preventDefault();
			voice.cancel();
			return;
		}
		if (paletteOpen && !e.nativeEvent.isComposing) {
			const n = paletteEntries.length;
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				setActiveEntry((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
				return;
			}
			if (e.key === "Enter" || e.key === "Tab") {
				e.preventDefault();
				const entry = paletteEntries[Math.min(activeEntry, n - 1)];
				if (entry) pickEntry(entry);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setPaletteDismissed(text);
				return;
			}
		}
		if (e.key === "Tab" && offerSuggestion && !e.shiftKey) {
			e.preventDefault();
			acceptSuggestion();
			return;
		}
		if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
		if (e.ctrlKey || e.metaKey) {
			e.preventDefault();
			void send(text);
			return;
		}
		if (text.endsWith("\n")) {
			e.preventDefault();
			void send(text);
		}
	};

	return (
		<div
			ref={rootRef}
			// Expanded, it covers the chat view and nothing outside it, so the
			// bars around the view stay where they are.
			className={`bg-cv-bg px-3 ${
				expanded ? "absolute inset-0 z-40 flex flex-col pt-3" : "shrink-0 border-t border-cv-border pt-2"
			} ${
				// The keyboard inside it keeps clear of the home indicator by itself, and
				// so does a docked one: its mark comes and goes in the very render that
				// moves the composer, which a measure is a frame behind.
				atScreenEdge && (!ownKeyboardUp || dockedKeyboard.docked)
					? "pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] in-data-keyboard-below:pb-3"
					: "pb-3"
			}`}
			onPointerDownCapture={takeOver}
			onKeyDownCapture={takeOver}
			onInputCapture={takeOver}
			data-testid="chat-composer"
			data-keep-clear="field"
			// Rides up with the keyboard inside it.
			data-keyboard-slides="with"
			// Its history and palette offer what to write next.
			data-keeps-keyboard
			data-no-swipe-room={noSwipeRoom || undefined}
		>
			{progress && !question && !expanded && (
				<div
					className="mx-auto mb-2 flex max-w-3xl items-center gap-2.5 px-1 text-[14px]"
					aria-live="polite"
					data-testid="chat-progress"
				>
					<Lamp variant="single" size="sm" state="working" />
					<span className="min-w-0 truncate text-cv-text">
						{progress.label}
						{progress.detail && (
							<span className="ml-2 font-mono text-[12.5px] text-cv-text-muted">{progress.detail}</span>
						)}
					</span>
				</div>
			)}
			{question && !expanded && (
				<QuestionCard
					question={question}
					busy={answering || cancelling || cancelledId === question.questionId}
					error={cancelError ?? answerError}
					onAnswer={(choices, text) => void answer(choices, text)}
					onWrite={() => textareaRef.current?.focus()}
					// Hermes's clarify waits with the pane still `processing`, whose
					// time is when the turn began, not when the question came up.
					since={waiting ? statusSince : undefined}
					onCancel={cancelQuestion && (() => void cancelQuestion())}
				/>
			)}
			{background && background.length > 0 && !panel.lines && !question && !expanded && (
				<div className="mx-auto mb-2 flex max-w-3xl">
					<button
						type="button"
						onClick={() => void openTasks()}
						className="flex items-center gap-2 rounded-full border border-cv-border px-3 py-1 text-cv-text-secondary text-xs hover:bg-cv-surface-hover"
						data-testid="chat-background"
					>
						<Lamp variant="single" size="sm" state="working" scan="idle" />
						{t("conversation.backgroundRunning", { what: background.join(", ") })}
						<span aria-hidden="true">›</span>
					</button>
				</div>
			)}
			{panel.lines && !question && !expanded && (
				<PanelCard
					agent={panelAgent}
					lines={panel.lines}
					busy={panel.busy}
					error={panel.error}
					onKey={(key) => void panel.press(key)}
				/>
			)}
			{paletteOpen && !expanded && (
				<SlashPalette
					entries={paletteEntries}
					active={activeEntry}
					onPick={pickEntry}
					onHover={setActiveEntry}
					short={fieldFocused && softKeyboard.active}
				/>
			)}
			{offerSuggestion && !question && (
				<div className="mx-auto mb-2 flex max-w-3xl">
					<button
						type="button"
						onClick={acceptSuggestion}
						aria-label={t("conversation.suggestionUse", { text: suggestion })}
						className="flex min-w-0 max-w-full items-center gap-2 rounded-full border border-cv-border bg-cv-surface px-3 py-1.5 text-left text-cv-text-secondary text-sm hover:bg-cv-surface-hover"
						data-testid="chat-suggestion"
					>
						<svg
							className="h-3.5 w-3.5 shrink-0 text-cv-text-muted"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth={2}
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" />
						</svg>
						<span className="truncate">{suggestion}</span>
					</button>
				</div>
			)}
			{showHistory && history.length > 0 && (
				<div className="mx-auto mb-2 max-h-40 max-w-3xl overflow-y-auto rounded-lg border border-cv-border bg-cv-surface">
					{history.map((item, i) => (
						<button
							type="button"
							// biome-ignore lint/suspicious/noArrayIndexKey: entries are unique, but a key from the text alone can be very long
							key={i}
							onClick={() => {
								setText(item);
								setShowHistory(false);
								textareaRef.current?.focus();
							}}
							className="block w-full truncate border-b border-cv-border/40 px-3 py-2 text-left text-sm text-cv-text last:border-b-0 hover:bg-cv-surface-hover"
						>
							{item}
						</button>
					))}
				</div>
			)}
			{attachments.length > 0 && (
				<div className="mx-auto mb-2 flex max-w-3xl flex-wrap gap-2">
					{attachments.map((a) => (
						<div key={a.key} className="relative h-16 w-16">
						<div className="relative h-full w-full overflow-hidden rounded-lg border border-cv-border bg-cv-surface">
							<img
								src={a.previewUrl}
								alt=""
								className={`h-full w-full object-cover ${a.path ? "" : "opacity-50"}`}
							/>
							{!a.path && !a.error && (
								<span className="absolute inset-0 flex items-center justify-center">
									<span className="h-4 w-4 animate-spin rounded-full border-2 border-white/70 border-t-transparent" />
								</span>
							)}
							{a.error && (
								<span
									className="absolute inset-x-0 bottom-0 bg-cv-bg/90 px-1 text-center text-[10px] text-danger"
									title={a.error}
								>
									{t("conversation.composerUploadFailed")}
								</span>
							)}
						</div>
							<button
								type="button"
								onClick={() => detach(a.key)}
								aria-label={t("conversation.composerRemoveImage")}
								className="-top-[11.5px] -right-[11.5px] absolute flex h-[44px] w-[44px] items-center justify-center"
							>
								<span className="flex h-5 w-5 items-center justify-center rounded-full border border-cv-border bg-cv-bg text-cv-text">
									<svg
										className="h-3 w-3"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										strokeWidth={2.5}
										strokeLinecap="round"
										aria-hidden="true"
									>
										<path d="M6 6l12 12M18 6L6 18" />
									</svg>
								</span>
							</button>
						</div>
					))}
				</div>
			)}
			<input
				ref={fileInputRef}
				type="file"
				accept={IMAGE_TYPES}
				multiple
				className="hidden"
				onChange={(e) => {
					if (e.target.files) attach(Array.from(e.target.files));
					e.target.value = "";
				}}
			/>
			<div
				className={`mx-auto flex max-w-3xl flex-col gap-1 rounded-sheet border border-cv-border bg-cv-surface pt-2 pr-2 pb-2 pl-3.5 focus-within:border-cv-text-muted/60 ${
					expanded ? "min-h-0 w-full flex-1" : ""
				}`}
			>
				<div
					ref={fieldRowRef}
					className={`flex gap-1 ${expanded ? "min-h-0 flex-1 items-stretch" : "items-start"}`}
				>
					<textarea
						ref={textareaRef}
						data-chat-field
						value={text}
						onChange={(e) => setText(e.target.value)}
						onKeyDown={onKeyDown}
						inputMode={softKeyboard.active ? "none" : undefined}
						data-own-keyboard
						onFocus={onFieldFocus}
						onBlur={onFieldBlur}
						onSelect={(e) => {
							caretRef.current = e.currentTarget.selectionEnd;
						}}
						onCompositionStart={() => {
							composingRef.current = true;
						}}
						onCompositionEnd={(e) => {
							composingRef.current = false;
							const held = heldSpeechRef.current;
							heldSpeechRef.current = null;
							caretRef.current = e.currentTarget.selectionEnd;
							if (held) addSpoken(held, false);
							endComposition();
						}}
						onPaste={(e) => {
							const files = Array.from(e.clipboardData.files).filter((f) =>
								f.type.startsWith("image/"),
							);
							if (files.length === 0) return;
							e.preventDefault();
							attach(files);
						}}
						rows={1}
						lang="ja"
						autoCapitalize="off"
						autoCorrect="off"
						spellCheck={false}
						aria-label={t("conversation.composerLabel")}
						placeholder={t(
							freeTextOption?.textOptional
								? "conversation.permissionWriteDeny"
								: freeTextOption
									? "conversation.questionAnswerInWords"
									: softKeyboard.active
										? "softKeyboard.placeholder"
										: "conversation.composerPlaceholder",
						)}
						className="min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-0.5 text-cv-text leading-relaxed placeholder:text-cv-text-muted focus:outline-none"
						style={{ fontSize: "16px" }}
					/>
					{(text || cleared || tall || expanded) && (
						<div className="-my-[9px] -mr-1.5 flex shrink-0 flex-col items-center">
							{(text || cleared) && (
								<button
									type="button"
									// Keeps the keyboard up for whoever is typing.
									onMouseDown={(e) => e.preventDefault()}
									onClick={clearOrRestore}
									disabled={sending}
									aria-label={t(
										text ? "conversation.composerClear" : "conversation.composerUndoClear",
									)}
									className="flex h-[44px] w-[44px] items-center justify-center rounded-full text-cv-text-muted hover:text-cv-text disabled:opacity-40"
									data-testid="chat-clear"
								>
									<svg
										className="h-5 w-5"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										strokeWidth={2}
										strokeLinecap="round"
										strokeLinejoin="round"
										aria-hidden="true"
									>
										{text ? (
											<path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M9 9l6 6M15 9l-6 6" />
										) : (
											<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />
										)}
									</svg>
								</button>
							)}
							{(tall || expanded) && (
								<button
									type="button"
									onClick={() => {
										setExpanded((prev) => !prev);
										textareaRef.current?.focus();
									}}
									aria-label={t(
										expanded ? "conversation.composerCollapse" : "conversation.composerExpand",
									)}
									aria-pressed={expanded}
									className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-cv-text-muted hover:bg-cv-surface-hover"
								>
									<svg
										className="h-4 w-4"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										strokeWidth={2}
										strokeLinecap="round"
										strokeLinejoin="round"
										aria-hidden="true"
									>
										{expanded ? (
											<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />
										) : (
											<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
										)}
									</svg>
								</button>
							)}
						</div>
					)}
				</div>
				{continuous && voiceStatus !== "starting" && (
					<ConversationStrip
						voice={voice}
						status={voiceStatus}
						sending={autoSending || sending}
						onCovered={() => void voice.finish("ended-hidden")}
					/>
				)}
				<div className="relative">
				{sentRun > 0 && (
					<VoiceWave
						key={sentRun}
						stage="sent"
						durationMs={SENT_LAMP_MS}
						onDone={() => setSentRun(0)}
						className="pointer-events-none absolute inset-0 z-10 flex"
					/>
				)}
				{autoSending ? (
					<AutoSendBar status={autoSendStatus} onStop={autoSend.stop} />
				) : voiceStatus !== "idle" ? (
					<VoiceBar
						voice={voice}
						status={voiceStatus}
						notice={voiceNotice}
						continuous={continuous}
						sendsItself={voice.sendsItself()}
					/>
				) : (
				<div className="flex items-center gap-2">
					<div ref={menuRef} className="relative">
					<button
						type="button"
						onClick={() => setMenuOpen((prev) => !prev)}
						aria-label={t("conversation.composerMore")}
						aria-expanded={menuOpen}
						className="group -m-[calc((44px_-_2.25rem)/2)] flex h-[44px] w-[44px] shrink-0 items-center justify-center"
					>
						<span
							className={`flex h-9 w-9 items-center justify-center rounded-full border border-cv-border ${
								menuOpen
									? "bg-cv-surface-hover text-cv-text"
									: "text-cv-text-secondary group-hover:bg-cv-surface-hover"
							}`}
						>
						<svg
							className="h-[18px] w-[18px]"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth={2}
							strokeLinecap="round"
							aria-hidden="true"
						>
							<path d="M12 5v14M5 12h14" />
						</svg>
						</span>
					</button>
					{menuOpen && (
						<div
							role="menu"
							className="absolute bottom-11 left-0 z-10 w-56 overflow-hidden rounded-xl border border-cv-border bg-cv-surface shadow-lg shadow-black/30"
						>
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setMenuOpen(false);
									fileInputRef.current?.click();
								}}
								className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-cv-text text-sm hover:bg-cv-surface-hover"
							>
								<svg
									className="h-4 w-4 text-cv-text-muted"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth={2}
									strokeLinecap="round"
									strokeLinejoin="round"
									aria-hidden="true"
								>
									<rect x="3" y="5" width="18" height="14" rx="2" />
									<circle cx="9" cy="10" r="1.5" />
									<path d="M21 16l-5-5-8 8" />
								</svg>
								{t("conversation.composerAttachImage")}
							</button>
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setMenuOpen(false);
									setHistory(loadInputHistory());
									setShowHistory((prev) => !prev);
								}}
								className="flex w-full items-center gap-3 border-cv-border border-t px-3.5 py-2.5 text-left text-cv-text text-sm hover:bg-cv-surface-hover"
							>
								<svg
									className="h-4 w-4 text-cv-text-muted"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth={2}
									strokeLinecap="round"
									strokeLinejoin="round"
									aria-hidden="true"
								>
									<path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
									<path d="M3 3v5h5M12 7v5l3 2" />
								</svg>
								{t("conversation.composerHistory")}
							</button>
						</div>
					)}
					</div>
					{modeAgent && (
						<ModeChip
							agent={modeAgent}
							sessionId={sessionId}
							blockId={blockId}
							peerId={peerId}
							// A question covers the input box, and its footer with it.
							readable={!waiting && !question}
						/>
					)}
					<span className="flex-1" />
					<button
						type="button"
						// Keeps the caret where it was.
						onMouseDown={(e) => e.preventDefault()}
						onClick={() => {
							setError(null);
							setMenuOpen(false);
							// Android raises the keyboard again for a box that is still
							// focused when the words are written into it, even one whose
							// keyboard the person had closed. `caretRef` remembers the place.
							if (isTouchDevice()) textareaRef.current?.blur();
							setAutoSendRefused(false);
							void voice.start(
								autoSetting.enabled ? autoSetting.silenceMs : null,
								autoSetting.continuous,
							);
						}}
						disabled={sending}
						aria-label={t("conversation.voiceStart")}
						className="-my-[6px] -mr-1 flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full text-cv-text-secondary hover:bg-cv-surface-hover disabled:opacity-40"
						data-testid="chat-mic"
					>
						<svg
							className="h-5 w-5"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth={2}
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<rect x="9" y="3" width="6" height="11" rx="3" />
							<path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
						</svg>
					</button>
					{showStop ? (
						<button
							type="button"
							onClick={() => void stop()}
							disabled={stopping}
							aria-label={t("conversation.composerStop")}
							className="-m-[calc((44px_-_2.25rem)/2)] flex h-[44px] w-[44px] shrink-0 items-center justify-center disabled:opacity-50"
						>
							<span className="flex h-9 w-9 items-center justify-center rounded-full bg-key">
								<span className="h-3 w-3 rounded-[3px] bg-key-text" />
							</span>
						</button>
					) : (
						<button
							type="button"
							{...WAITS_FOR_KEYBOARD}
							// The box losing the focus would end the wait for the word being typed.
							onMouseDown={(e) => keyboardKeys.current && e.preventDefault()}
							onClick={() => {
								if (keyboardKeys.current) keyboardKeys.current.send(() => sendBox.current());
								else void send(text);
							}}
							disabled={!canSend && !(freeToSend && wordsComing)}
							aria-label={t("conversation.composerSend")}
							className="-m-[calc((44px_-_2.25rem)/2)] flex h-[44px] w-[44px] shrink-0 items-center justify-center disabled:opacity-40"
						>
							<span className="flex h-9 w-9 items-center justify-center rounded-full bg-key text-key-text">
							<svg
								className="h-4 w-4"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth={2.2}
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="M12 19V5M5 12l7-7 7 7" />
							</svg>
							</span>
						</button>
					)}
				</div>
				)}
				</div>
			</div>
			{voiceNotice && (
				<div
					className={`mx-auto mt-1.5 flex max-w-3xl items-center gap-2 text-xs ${
						QUIET_NOTICES.has(voiceNotice)
							? "text-cv-text-secondary"
							: "text-danger"
					}`}
					role="alert"
					data-testid="voice-notice"
				>
					<span className="min-w-0 flex-1">{t(VOICE_NOTICE_KEYS[voiceNotice])}</span>
					{voiceCanRetry && (
						<button
							type="button"
							onClick={() => void voice.retry()}
							className="min-h-[44px] shrink-0 rounded-full border border-cv-border px-4 text-cv-text hover:bg-cv-surface-hover"
						>
							{t(
								voiceNotice === "silent"
									? "conversation.voiceWriteAnyway"
									: "conversation.voiceRetry",
							)}
						</button>
					)}
					<button
						type="button"
						onClick={voice.dismiss}
						aria-label={t("conversation.voiceDismiss")}
						className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full text-cv-text-muted hover:bg-cv-surface-hover"
					>
						<svg
							className="h-4 w-4"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth={2}
							strokeLinecap="round"
							aria-hidden="true"
						>
							<path d="M6 6l12 12M18 6L6 18" />
						</svg>
					</button>
				</div>
			)}
			{autoSendRefused && text && (
				<div
					className="mx-auto mt-1.5 max-w-3xl text-cv-text-secondary text-xs"
					role="status"
					data-testid="auto-send-refused"
				>
					{t(
						autoSendRefused === "conversation"
							? "conversation.endedAsking"
							: "conversation.autoSendRefused",
					)}
				</div>
			)}
			{error && (
				<div className="mx-auto mt-1.5 max-w-3xl text-danger text-xs" role="alert">
					{error}
				</div>
			)}
			{ownKeyboardUp &&
				(() => {
					const keyboard = (
						<SoftKeyboard
							className={dockedKeyboard.docked ? "" : "-mx-3 -mb-3 mt-2"}
							target={keyTarget}
							keysRef={keyboardKeys}
							onWaiting={setWordsComing}
							onSubmit={submitFromKeyboard}
							onSystemKeyboard={softKeyboard.toSystem}
							sideKeys={sideKeys}
							// The arrows go through the palette, and Esc closes it.
							sideKeysStay={query !== null}
							words={words}
							session={{ id: sessionId, peerId }}
						/>
					);
					if (!dockedKeyboard.docked) return keyboard;
					return dockedKeyboard.el ? createPortal(keyboard, dockedKeyboard.el) : null;
				})()}
			{fieldFocused && softKeyboard.standingIn && <OwnKeyboardReturn onReturn={softKeyboard.toOwn} />}
		</div>
	);
}
