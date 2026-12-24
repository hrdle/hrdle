import { forwardRef, memo, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PaneKeyboard, usePaneLine } from "../keyboard/PaneKeyboard";
import type { KeyboardPane } from "../keyboard/word-candidates";
import type { CursorText } from "./pane-term";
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
				<PaneKeyboard
					line={line}
					sessionId={sessionId}
					peerId={peerId}
					pane={pane}
					onReading={onReading}
					onSystemKeyboard={onSystemKeyboard}
					onImage={() => fileInputRef.current?.click()}
					uploading={isUploading}
					putAway="swipe"
				/>
			</div>
		);
	}),
);
