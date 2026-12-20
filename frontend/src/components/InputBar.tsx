import { forwardRef, memo, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { paneTarget } from "../keyboard/key-target";
import { OwnKeyboardReturn, type RowKey, SoftKeyboard } from "../keyboard/SoftKeyboard";
import { type KeyboardPane, usePaneWordSource } from "../keyboard/word-candidates";
import { bracketedPaste, imagePastePayload } from "../utils/terminal-paste";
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
	/** Which session and pane it types into: decides the keyboard's first mode and its candidates. */
	sessionId?: string;
	pane?: KeyboardPane;
	/** The word being composed, drawn by the terminal at its cursor. */
	onReading?: (reading: string) => void;
	/** Hands the pane to the system keyboard, or takes it back. */
	onSystemKeyboard?: (on: boolean) => void;
}

/**
 * The phone's keyboard for a pane: Hrdle's flick keyboard typing straight
 * into it. A word is composed here and shown at the pane's cursor; what is
 * committed goes to the pane at once, as a terminal's own IME delivers it.
 */
export const InputBar = memo(
	forwardRef<InputBarRef, InputBarProps>(function InputBar(
		{
			inputMode,
			setInputMode,
			sendRef,
			hideKeyboard,
			peerId,
			sessionId,
			pane,
			onReading,
			onSystemKeyboard,
		},
		ref,
	) {
		const { t } = useTranslation();
		const fileInputRef = useRef<HTMLInputElement>(null);
		const [isUploading, setIsUploading] = useState(false);
		const [system, setSystem] = useState(false);
		const words = usePaneWordSource({
			sessionId: sessionId ?? "",
			blockId: pane?.blockId,
			peerId,
			agent: pane?.agent,
			cwd: pane?.cwd,
			// Until the session list says which pane this is, it is not taken for a shell.
			quick: !!pane,
		});

		const target = useMemo(() => paneTarget((data) => sendRef.current(data)), [sendRef]);

		/** A key that is not text: the line it was typed on is no longer known. */
		const key = (data: string, atStart = false) => () => {
			target.lineBroken(atStart);
			sendRef.current(data);
		};

		// Another pane is another line: what was typed into the last one is not before this caret.
		// biome-ignore lint/correctness/useExhaustiveDependencies: the pane changing is the trigger
		useEffect(() => {
			target.lineBroken(true);
		}, [target, sessionId, pane?.blockId]);

		useImperativeHandle(
			ref,
			() => ({
				// Text handed over to be typed (a file's path): it goes in as a
				// paste, and the pane's own line holds it from there.
				setText: (text: string) => {
					setInputMode("input");
					target.lineBroken();
					sendRef.current(bracketedPaste(text));
				},
			}),
			[setInputMode, target, sendRef],
		);

		const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
			const file = e.target.files?.[0];
			if (!file) return;
			e.target.value = "";
			setIsUploading(true);
			try {
				const result = await uploadImage(file, peerId);
				if (result.ok && result.path) {
					target.lineBroken();
					sendRef.current(imagePastePayload(result.path));
				} else {
					console.error("Upload failed:", result.error);
					showToast({ text: t("files.uploadFailed", { error: result.error ?? "" }), error: true });
				}
			} finally {
				setIsUploading(false);
			}
		};

		const rowKeys: RowKey[] = [
			{ id: "esc", label: "Esc", onPress: key("\x1b") },
			{ id: "tab", label: "Tab", onPress: key("\t") },
			{ id: "stab", label: "⇧Tab", onPress: key("\x1b[Z") },
			{ id: "c", label: "^C", tone: "danger", onPress: key("\x03", true) },
			{ id: "r", label: "^R", onPress: key("\x12") },
			{ id: "o", label: "^O", onPress: key("\x0f") },
			{ id: "left", label: "←", onPress: key("\x1b[D"), withCtrl: key("\x1b[1;5D") },
			{ id: "right", label: "→", onPress: key("\x1b[C"), withCtrl: key("\x1b[1;5C") },
			{ id: "up", label: "↑", onPress: key("\x1b[A"), withCtrl: key("\x1b[1;5A") },
			{ id: "down", label: "↓", onPress: key("\x1b[B"), withCtrl: key("\x1b[1;5B") },
		];
		const bandKeys: RowKey[] = [
			{
				id: "image",
				label: isUploading ? "…" : `+ ${t("softKeyboard.image")}`,
				onPress: () => {
					if (!isUploading) fileInputRef.current?.click();
				},
			},
		];

		const toSystem = (on: boolean) => {
			setSystem(on);
			onSystemKeyboard?.(on);
		};

		if (hideKeyboard || inputMode === "hidden") return null;

		return (
			<div className="shrink-0 bg-th-surface border-t border-th-border" data-onboarding="keyboard">
				<input
					type="file"
					accept="image/png,image/jpeg,image/gif,image/webp"
					className="hidden"
					ref={fileInputRef}
					onChange={handleFileSelect}
				/>
				{system ? (
					<OwnKeyboardReturn onReturn={() => toSystem(false)} />
				) : (
					<SoftKeyboard
						target={target}
						onSubmit={key("\r", true)}
						onSystemKeyboard={() => toSystem(true)}
						onControl={(code) => key(code)()}
						rowKeys={rowKeys}
						bandKeys={bandKeys}
						// A shell takes commands and paths, an agent sentences.
						defaultMode={pane && !pane.agent ? "alpha" : "kana"}
						words={words}
						resetKey={`${sessionId ?? ""}:${pane?.blockId ?? ""}`}
						onReading={onReading}
					/>
				)}
			</div>
		);
	}),
);
