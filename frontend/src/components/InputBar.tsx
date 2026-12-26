import { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PaneKeyboard, usePaneLine } from "../keyboard/PaneKeyboard";
import type { KeyboardPane } from "../keyboard/word-candidates";
import type { CursorText } from "./pane-term";
import { MicButton, PlusFace } from "./chat/ComposerButtons";
import { useVoiceInput } from "./chat/useVoiceInput";
import { VoiceBar } from "./chat/VoiceBar";
import { VoiceNoticeRow } from "./chat/VoiceNoticeRow";
import { imagePastePayload } from "../utils/terminal-paste";
import { showToast } from "../utils/toast";
import { uploadImage } from "../utils/upload-image";

export type InputMode = "hidden" | "input";

export interface InputBarRef {
	setText: (text: string) => void;
}

interface InputBarProps {
	inputMode: InputMode;
	setInputMode: (mode: InputMode) => void;
	sendRef: React.RefObject<(data: string) => void>;
	hideKeyboard?: boolean;
	/** Peer this terminal targets; used to route image uploads. Unset = local. */
	peerId?: string;
	sessionId?: string;
	pane?: KeyboardPane;
	/** The word being composed, drawn by the terminal at its cursor. */
	onReading?: (reading: string) => void;
	/** What the terminal shows either side of its cursor. */
	cursorTextRef: React.RefObject<() => CursorText | null>;
	/** Hands the pane to the system keyboard, or takes it back. */
	onSystemKeyboard?: (on: boolean) => void;
}

/** The phone's keyboard for a pane, under the terminal. */
export const InputBar = memo(
	forwardRef<InputBarRef, InputBarProps>(function InputBar(
		{ inputMode, setInputMode, sendRef, hideKeyboard, peerId, sessionId, pane, onReading, cursorTextRef, onSystemKeyboard },
		ref,
	) {
		const { t } = useTranslation();
		const fileInputRef = useRef<HTMLInputElement>(null);
		const line = usePaneLine((data) => sendRef.current(data), () => cursorTextRef.current(), sessionId, pane?.blockId);
		const [isUploading, setIsUploading] = useState(false);
		// Pasted and left there: Enter is the person's to press, in a shell above all.
		const { status, notice, canRetry, voice } = useVoiceInput(sessionId ?? "", pane?.blockId ?? "", peerId, (text) => line.paste(text));

		// The bar that shows the microphone is open goes with the keyboard. What was
		// said still goes to the pane, unless the chat now stands in front of it.
		const putAway = inputMode === "hidden";
		useEffect(() => {
			// Not open yet, it would open after the bar has gone.
			if (hideKeyboard || (putAway && voice.getState().status === "starting")) voice.cancel();
			else if (putAway) void voice.finish();
		}, [hideKeyboard, putAway, voice]);

		useImperativeHandle(
			ref,
			() => ({
				setText: (text: string) => {
					setInputMode("input");
					line.paste(text);
				},
			}),
			[setInputMode, line],
		);

		const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
			const file = e.target.files?.[0];
			if (!file) return;
			e.target.value = "";
			setIsUploading(true);
			try {
				const result = await uploadImage(file, peerId);
				if (result.ok && result.path) {
					sendRef.current(imagePastePayload(result.path));
				} else {
					console.error("Upload failed:", result.error);
					showToast({ text: t("files.uploadFailed", { error: result.error ?? "" }), error: true });
				}
			} finally {
				setIsUploading(false);
			}
		};

		if (hideKeyboard || inputMode === "hidden") return null;

		return (
			<div className="shrink-0 bg-th-surface border-t border-th-border" data-onboarding="keyboard" data-keyboard-slides>
				<input
					type="file"
					accept="image/png,image/jpeg,image/gif,image/webp"
					className="hidden"
					ref={fileInputRef}
					onChange={handleFileSelect}
				/>
				{notice && (
					<div className="px-3">
						<VoiceNoticeRow voice={voice} notice={notice} canRetry={canRetry} />
					</div>
				)}
				<PaneKeyboard
					line={line}
					sessionId={sessionId}
					peerId={peerId}
					pane={pane}
					onReading={onReading}
					onSystemKeyboard={onSystemKeyboard}
					below={
						status !== "idle" ? (
							<div className="px-3">
								<VoiceBar voice={voice} status={status} continuous={false} sendsItself={false} notice={notice} low />
							</div>
						) : (
							<div className="flex h-[44px] items-center justify-between px-2">
								<button
									type="button"
									onMouseDown={(e) => e.preventDefault()}
									onClick={() => {
										line.target.lineBroken();
										fileInputRef.current?.click();
									}}
									disabled={isUploading}
									aria-label={t("softKeyboard.addImage")}
									className="group -m-[calc((44px_-_2.25rem)/2)] flex h-[44px] w-[44px] shrink-0 items-center justify-center disabled:animate-pulse disabled:opacity-40"
								>
									<PlusFace />
								</button>
								<MicButton onClick={() => void voice.start()} />
							</div>
						)
					}
					putAway="swipe"
				/>
			</div>
		);
	}),
);
