/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import {
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	ChevronUp,
	Clock,
	CornerDownLeft,
	FileText,
	X,
} from "lucide-react";
import {
	forwardRef,
	memo,
	useCallback,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { bracketedPaste, imagePastePayload } from "../utils/terminal-paste";
import { uploadImage } from "../utils/upload-image";
import { Keyboard } from "./Keyboard";
import { type RowKey, OwnKeyboardReturn, SoftKeyboard } from "../keyboard/SoftKeyboard";
import { moveCaret } from "../keyboard/field";
import { useTranslation } from "react-i18next";
import { useSoftKeyboard } from "../keyboard/setting";
import { type KeyboardPane, usePaneWordSource } from "../keyboard/word-candidates";
import { loadInputHistory, pushInputHistory } from "../utils/input-history";

export type InputMode = "hidden" | "shortcuts" | "input";

export interface InputBarRef {
	setText: (text: string) => void;
}

interface InputBarProps {
	inputMode: InputMode;
	setInputMode: (mode: InputMode) => void;
	sendRef: React.RefObject<(data: string) => void>;
	fitTerminal: () => void;
	isTablet: boolean;
	overlayContent?: React.ReactNode;
	onOverlayTap?: () => void;
	showOverlay?: boolean;
	hideKeyboard?: boolean;
	/** Peer this terminal targets; used to route image uploads. Unset = local. */
	/** Which session and pane it types into: decides the keyboard's first mode and its candidates. */
	sessionId?: string;
	pane?: KeyboardPane;
	peerId?: string;
}

export const InputBar = memo(
	forwardRef<InputBarRef, InputBarProps>(function InputBar(
		{
			inputMode,
			setInputMode,
			sendRef,
			fitTerminal,
			isTablet,
			overlayContent,
			onOverlayTap,
			showOverlay = true,
			hideKeyboard,
			peerId,
			sessionId,
			pane,
		},
		ref,
	) {
		const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
		const fileInputRef = useRef<HTMLInputElement>(null);
		const [inputValue, setInputValue] = useState("");
		const [showInputHistory, setShowInputHistory] = useState(false);
		const softKeyboard = useSoftKeyboard(inputRef);
		const { t } = useTranslation();
		const words = usePaneWordSource({
			sessionId: sessionId ?? "",
			blockId: pane?.blockId,
			peerId,
			agent: pane?.agent,
			cwd: pane?.cwd,
			// Until the session list says which pane this is, it is not taken for a shell.
			quick: !!pane,
		});

		useImperativeHandle(
			ref,
			() => ({
				setText: (text: string) => {
					setInputValue(text);
					setInputMode("input");
					setTimeout(() => inputRef.current?.focus(), 100);
				},
			}),
			[setInputMode],
		);
		const inputHistoryRef = useRef<string[]>(loadInputHistory());
		const [isUploading, setIsUploading] = useState(false);
		const [isAnimating, setIsAnimating] = useState(false);
		const [showHint, setShowHint] = useState(true);
		const hintTimeoutRef = useRef<number | null>(null);

		// Keyboard position for tablet
		const [keyboardPosition, setKeyboardPosition] = useState<"left" | "right">(
			"right",
		);
		const [showPositionToggle, setShowPositionToggle] = useState(true);
		const positionToggleTimeoutRef = useRef<number | null>(null);

		// Swipe handling
		const inputBarSwipeRef = useRef<{ startX: number; startY: number } | null>(
			null,
		);

		// Clear the auto-hide timers on unmount so they don't fire after the
		// component is gone (it returns null in "hidden" mode).
		useEffect(() => {
			return () => {
				if (hintTimeoutRef.current) clearTimeout(hintTimeoutRef.current);
				if (positionToggleTimeoutRef.current)
					clearTimeout(positionToggleTimeoutRef.current);
			};
		}, []);

		// Auto-hide position toggle
		const resetPositionToggleTimer = useCallback(() => {
			if (positionToggleTimeoutRef.current)
				clearTimeout(positionToggleTimeoutRef.current);
			positionToggleTimeoutRef.current = window.setTimeout(
				() => setShowPositionToggle(false),
				3000,
			);
		}, []);

		const handlePositionToggle = () => {
			setKeyboardPosition((p) => (p === "right" ? "left" : "right"));
			setShowPositionToggle(true);
			resetPositionToggleTimer();
		};

		const addToInputHistory = (text: string) => {
			inputHistoryRef.current = pushInputHistory(inputHistoryRef.current, text);
		};

		const submit = () => {
			const text = inputRef.current?.value ?? inputValue;
			if (text) {
				addToInputHistory(text);
				sendRef.current(text.includes("\n") ? bracketedPaste(text) : text);
			}
			sendRef.current("\r");
			setInputValue("");
			setShowInputHistory(false);
		};

		// The arrows move the caret through a line being written, and reach the
		// pane once there is none - the same split the hardware keys make.
		const arrow = (dir: "left" | "right" | "up" | "down") => {
			const el = inputRef.current;
			if (el?.value && (dir === "left" || dir === "right")) {
				moveCaret(el, dir === "left" ? -1 : 1);
				return;
			}
			const seq = { up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D" }[dir];
			sendRef.current(seq);
		};

		const rowKeys: RowKey[] = [
			{ id: "esc", label: "Esc", onPress: () => sendRef.current("\x1b") },
			{ id: "tab", label: "Tab", onPress: () => sendRef.current("\t") },
			{ id: "stab", label: "⇧Tab", onPress: () => sendRef.current("\x1b[Z") },
			{ id: "c", label: "^C", tone: "danger", onPress: () => sendRef.current("\x03") },
			{ id: "r", label: "^R", onPress: () => sendRef.current("\x12") },
			{ id: "o", label: "^O", onPress: () => sendRef.current("\x0f") },
			{ id: "left", label: "←", onPress: () => arrow("left") },
			{ id: "right", label: "→", onPress: () => arrow("right") },
			{ id: "up", label: "↑", onPress: () => arrow("up") },
			{ id: "down", label: "↓", onPress: () => arrow("down") },
		];

		const handleInputKeyDown = (
			e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>,
		) => {
			if (e.key === "Enter" && !e.nativeEvent.isComposing) {
				if (inputValue.endsWith("\n")) {
					e.preventDefault();
					const text = inputValue.replace(/\n$/, "");
					if (text) {
						addToInputHistory(text);
						if (text.includes("\n")) {
							sendRef.current(bracketedPaste(text));
						} else {
							sendRef.current(text);
						}
					}
					sendRef.current("\r");
					setInputValue("");
					setShowInputHistory(false);
				}
			} else if (
				e.key === "Backspace" &&
				!inputValue &&
				!e.nativeEvent.isComposing
			) {
				e.preventDefault();
				sendRef.current("\x7f");
			} else if (!inputValue && !e.nativeEvent.isComposing) {
				const arrowKeys: Record<string, string> = {
					ArrowUp: "\x1b[A",
					ArrowDown: "\x1b[B",
					ArrowLeft: "\x1b[D",
					ArrowRight: "\x1b[C",
				};
				if (arrowKeys[e.key]) {
					e.preventDefault();
					sendRef.current(arrowKeys[e.key]);
				}
			}
		};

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
					sendRef.current(
						`\r\n[Upload error: ${result.error || "Unknown error"}]\r\n`,
					);
				}
			} finally {
				setIsUploading(false);
			}
		};

		const handleOpenFilePicker = () => fileInputRef.current?.click();

		const handleInputBarTouchStart = (e: React.TouchEvent) => {
			inputBarSwipeRef.current = {
				startX: e.touches[0].clientX,
				startY: e.touches[0].clientY,
			};
		};

		const handleInputBarTouchEnd = (e: React.TouchEvent) => {
			if (!inputBarSwipeRef.current) return;
			const deltaX =
				e.changedTouches[0].clientX - inputBarSwipeRef.current.startX;
			const deltaY =
				e.changedTouches[0].clientY - inputBarSwipeRef.current.startY;

			if (Math.abs(deltaX) > 50 && Math.abs(deltaX) > Math.abs(deltaY)) {
				setShowHint(true);
				if (hintTimeoutRef.current) clearTimeout(hintTimeoutRef.current);
				hintTimeoutRef.current = window.setTimeout(
					() => setShowHint(false),
					3000,
				);

				if (deltaX > 0 && inputMode === "shortcuts") {
					setIsAnimating(true);
					setInputMode("input");
					setTimeout(() => {
						setIsAnimating(false);
						inputRef.current?.focus();
						fitTerminal();
					}, 350);
				} else if (deltaX < 0 && inputMode === "input") {
					setIsAnimating(true);
					setInputMode("shortcuts");
					setInputValue("");
					setTimeout(() => {
						setIsAnimating(false);
						fitTerminal();
					}, 350);
				}
			}
			inputBarSwipeRef.current = null;
		};

		if (hideKeyboard || inputMode === "hidden") return null;

		return (
			<div
				className="shrink-0 bg-th-bg border-t border-green-500 relative"
				onTouchStart={handleInputBarTouchStart}
				onTouchEnd={handleInputBarTouchEnd}
			>
				{showOverlay && overlayContent}

				{!showOverlay && overlayContent && onOverlayTap && (
					<div
						className="h-4 flex items-center justify-center"
						onClick={onOverlayTap}
					>
						<div className="w-10 h-1 bg-th-surface-active rounded-full" />
					</div>
				)}

				<input
					type="file"
					accept="image/png,image/jpeg,image/gif,image/webp"
					className="hidden"
					ref={fileInputRef}
					onChange={handleFileSelect}
				/>

				{/* The tablet's handle for which side the keyboard docks on; a phone has
				    no side to choose. */}
				{!overlayContent && isTablet && (
					<div
						className={`bg-th-surface flex justify-between items-center overflow-hidden transition-all duration-300 ${
							isTablet
								? showPositionToggle
									? "px-2 py-1"
									: "h-0 py-0"
								: "px-2 py-1"
						}`}
						onClick={() =>
							isTablet && !showPositionToggle && setShowPositionToggle(true)
						}
					>
						{(!isTablet || showPositionToggle) && (
							<span className="text-xs text-th-text-muted">
								{showHint && "Scroll to close"}
							</span>
						)}
						{isTablet && inputMode === "shortcuts" && showPositionToggle && (
							<button
								type="button"
								onClick={handlePositionToggle}
								className="px-2 py-0.5 bg-th-surface-hover text-th-text-secondary text-xs rounded"
							>
								{keyboardPosition === "right" ? "<- Left" : "Right ->"}
							</button>
						)}
					</div>
				)}

				{isTablet && !showPositionToggle && inputMode === "shortcuts" && (
					<div
						className="h-2 bg-th-surface flex items-center justify-center"
						onClick={() => setShowPositionToggle(true)}
					>
						<div className="w-8 h-0.5 bg-th-surface-active rounded-full" />
					</div>
				)}

				{isAnimating ? (
					<div className="overflow-hidden">
						<div
							className="flex transition-transform duration-300 ease-out"
							style={{
								transform:
									inputMode === "input" ? "translateX(-100%)" : "translateX(0)",
							}}
						>
							<div
								className={`w-full flex-shrink-0 ${isTablet ? "flex" : ""} ${isTablet ? (keyboardPosition === "left" ? "justify-start" : "justify-end") : ""}`}
							>
								<div className={isTablet ? "w-1/3 max-w-sm" : "w-full"}>
									<Keyboard
										onSend={(char) => sendRef.current(char)}
										onFilePicker={handleOpenFilePicker}
										isUploading={isUploading}
										compact={isTablet}
										showModeToggle={true}
										inputMode="keyboard"
										onInputModeChange={(mode) => {
											if (mode === "input") {
												setIsAnimating(true);
												setInputMode("input");
												setTimeout(() => {
													setIsAnimating(false);
													inputRef.current?.focus();
													fitTerminal();
												}, 350);
											}
										}}
									/>
								</div>
							</div>
							<div className="w-full flex-shrink-0 p-2 bg-th-bg">
								{showInputHistory && inputHistoryRef.current.length > 0 && (
									<div className="max-h-40 overflow-y-auto border border-th-border rounded bg-th-bg mb-1">
										{inputHistoryRef.current.map((item, i) => (
											<button
												type="button"
												// biome-ignore lint/suspicious/noArrayIndexKey: history may contain duplicates; composite index keeps uniqueness
												key={`${i}-${item}`}
												onClick={() => {
													setInputValue(item);
													setShowInputHistory(false);
													inputRef.current?.focus();
												}}
												onContextMenu={(e) => e.preventDefault()}
												className="w-full text-left px-3 py-2 text-sm text-th-text hover:bg-th-surface-hover active:bg-th-surface-active border-b border-th-border/30 last:border-b-0 truncate"
											>
												{item}
											</button>
										))}
									</div>
								)}
								<div className="flex gap-1.5">
									<input
										type="text"
										inputMode="text"
										lang="ja"
										value={inputValue}
										onChange={(e) => setInputValue(e.target.value)}
										onKeyDown={handleInputKeyDown}
										autoCapitalize="off"
										autoCorrect="off"
										autoComplete="off"
										spellCheck={false}
										placeholder="Enter to send"
										className="flex-1 px-3 py-2 bg-th-surface border border-th-border rounded text-th-text placeholder-th-text-muted focus:outline-none focus:border-green-500"
										style={{ fontSize: "16px" }}
									/>
									<button
										type="button"
										onClick={() => {
											inputHistoryRef.current = loadInputHistory();
											setShowInputHistory((prev) => !prev);
										}}
										className={`px-2.5 rounded border border-th-border ${showInputHistory ? "bg-blue-700 text-white border-blue-700" : "bg-th-surface text-th-text-secondary"}`}
									>
										<svg
											aria-hidden="true"
											className="w-5 h-5"
											fill="none"
											stroke="currentColor"
											viewBox="0 0 24 24"
										>
											<path
												strokeLinecap="round"
												strokeLinejoin="round"
												strokeWidth={2}
												d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
											/>
										</svg>
									</button>
								</div>
							</div>
						</div>
					</div>
				) : inputMode === "shortcuts" ? (
					<div
						className={`${isTablet ? "flex" : ""} ${isTablet ? (keyboardPosition === "left" ? "justify-start" : "justify-end") : ""}`}
					>
						<input
							type="text"
							inputMode="none"
							className="absolute opacity-0 w-0 h-0 pointer-events-none"
							tabIndex={-1}
							ref={inputRef as React.RefObject<HTMLInputElement | null>}
						/>
						<div
							className={isTablet ? "w-1/3 max-w-sm" : "w-full"}
							data-onboarding="keyboard"
						>
							<Keyboard
								onSend={(char) => sendRef.current(char)}
								onFilePicker={handleOpenFilePicker}
								isUploading={isUploading}
								compact={isTablet}
								showModeToggle={true}
								inputMode="keyboard"
								onInputModeChange={(mode) => {
									if (mode === "input") {
										setIsAnimating(true);
										setInputMode("input");
										setTimeout(() => {
											setIsAnimating(false);
											inputRef.current?.focus();
											fitTerminal();
										}, 350);
									}
								}}
							/>
						</div>
					</div>
				) : (
					<div className="bg-th-surface">
						<div className="flex items-center justify-between px-2 py-1.5 border-b border-th-tint/[0.04]">
							<div className="inline-flex bg-th-tint/[0.04] rounded-md p-0.5">
								<button
									type="button"
									onClick={() => {
										setIsAnimating(true);
										setInputMode("shortcuts");
										setInputValue("");
										setShowInputHistory(false);
										setTimeout(() => {
											setIsAnimating(false);
											fitTerminal();
										}, 350);
									}}
									className="px-3 py-1 text-[11px] text-th-text-faint rounded font-medium transition-colors"
								>
									Keyboard
								</button>
								<button
									type="button"
									className="px-3 py-1 text-[11px] bg-th-tint/[0.08] text-th-text-soft rounded font-medium"
								>
									Input
								</button>
							</div>
							<button
								type="button"
								onClick={() => {
									setInputMode("hidden");
									fitTerminal();
								}}
								className="p-1.5 text-th-text-faint hover:text-th-text-secondary rounded transition-colors"
							>
								<X className="w-4 h-4" />
							</button>
						</div>

						<div className="px-2.5 pt-2 pb-1.5">
							{showInputHistory && inputHistoryRef.current.length > 0 && (
								<div className="max-h-28 overflow-y-auto border border-th-tint/[0.06] rounded-md bg-th-bg mb-2">
									{inputHistoryRef.current.map((item, i) => (
										<button
											type="button"
											// biome-ignore lint/suspicious/noArrayIndexKey: history may contain duplicates; composite index keeps uniqueness
											key={`${i}-${item}`}
											onClick={() => {
												setInputValue(item);
												setShowInputHistory(false);
												inputRef.current?.focus();
											}}
											onContextMenu={(e) => e.preventDefault()}
											className="w-full text-left px-3 py-2 text-[12px] text-th-text-soft hover:bg-th-tint/[0.06] border-b border-th-tint/[0.04] last:border-b-0 truncate transition-colors"
										>
											{item}
										</button>
									))}
								</div>
							)}
							<textarea
								ref={inputRef as React.RefObject<HTMLTextAreaElement | null>}
								inputMode={softKeyboard.active ? "none" : "text"}
								lang="ja"
								value={inputValue}
								onChange={(e) => setInputValue(e.target.value)}
								onKeyDown={handleInputKeyDown}
								autoCapitalize="off"
								autoCorrect="off"
								autoComplete="off"
								spellCheck={false}
								// biome-ignore lint/a11y/noAutofocus: required to show OS keyboard on mode switch
								autoFocus
								placeholder={softKeyboard.active ? t("softKeyboard.placeholder") : "Enter twice to send"}
								rows={Math.min(Math.max(inputValue.split("\n").length, 1), 5)}
								className="w-full px-3 py-2 bg-th-bg border border-th-tint/[0.08] rounded-md text-[13px] text-th-text placeholder:text-th-text-faint focus:outline-none focus:border-blue-500/50 resize-none mb-1.5"
								style={{ fontSize: "16px" }}
							/>
							<div className="flex items-center gap-1.5">
								<button
									type="button"
									onClick={() => {
										inputHistoryRef.current = loadInputHistory();
										setShowInputHistory((prev) => !prev);
									}}
									className={`h-9 w-14 flex items-center justify-center rounded-md transition-colors ${
										showInputHistory
											? "bg-blue-600 text-white"
											: "bg-th-tint/[0.06] text-th-text-secondary active:bg-th-tint/[0.1]"
									}`}
								>
									<Clock className="w-4 h-4" />
								</button>
								<button
									type="button"
									onClick={handleOpenFilePicker}
									disabled={isUploading}
									className={`h-9 w-14 flex items-center justify-center rounded-md ${
										isUploading
											? "bg-th-tint/[0.06] text-th-text-faint"
											: "bg-th-tint/[0.06] text-th-text-secondary active:bg-th-tint/[0.1]"
									}`}
								>
									<FileText className="w-4 h-4" />
								</button>
								{inputValue && (
									<button
										type="button"
										onClick={() => {
											setInputValue("");
											inputRef.current?.focus();
										}}
										className="h-9 w-14 flex items-center justify-center rounded-md bg-th-tint/[0.06] text-th-text-muted active:bg-th-tint/[0.1]"
									>
										<X className="w-4 h-4" />
									</button>
								)}
								<div className="flex-1" />
								{!softKeyboard.active && (
									<>
										<button
											type="button"
											onClick={() => sendRef.current("\x1b[D")}
											className="h-9 w-10 shrink-0 flex items-center justify-center rounded-md bg-th-tint/[0.06] text-th-text-secondary active:bg-th-tint/[0.1]"
										>
											<ChevronLeft className="w-4 h-4" />
										</button>
										<button
											type="button"
											onClick={() => sendRef.current("\x1b[A")}
											className="h-9 w-10 shrink-0 flex items-center justify-center rounded-md bg-th-tint/[0.06] text-th-text-secondary active:bg-th-tint/[0.1]"
										>
											<ChevronUp className="w-4 h-4" />
										</button>
										<button
											type="button"
											onClick={() => sendRef.current("\x1b[B")}
											className="h-9 w-10 shrink-0 flex items-center justify-center rounded-md bg-th-tint/[0.06] text-th-text-secondary active:bg-th-tint/[0.1]"
										>
											<ChevronDown className="w-4 h-4" />
										</button>
										<button
											type="button"
											onClick={() => sendRef.current("\x1b[C")}
											className="h-9 w-10 shrink-0 flex items-center justify-center rounded-md bg-th-tint/[0.06] text-th-text-secondary active:bg-th-tint/[0.1]"
										>
											<ChevronRight className="w-4 h-4" />
										</button>
										<button
											type="button"
											onClick={submit}
											className="h-9 w-14 flex items-center justify-center rounded-md bg-blue-600 active:bg-blue-700 text-white"
										>
											<CornerDownLeft className="w-4 h-4" strokeWidth={1.5} />
										</button>
									</>
								)}
							</div>
						</div>
						{softKeyboard.active && (
							<SoftKeyboard
								target={inputRef}
								onSubmit={submit}
								onSystemKeyboard={softKeyboard.toSystem}
								// As with the system keyboard: an empty field deletes in the pane.
								onEmptyBackspace={() => sendRef.current("\x7f")}
								rowKeys={rowKeys}
								// A shell takes commands and paths, an agent sentences.
								defaultMode={pane && !pane.agent ? "alpha" : "kana"}
								words={words}
								resetKey={`${sessionId ?? ""}:${pane?.blockId ?? ""}`}
							/>
						)}
						{softKeyboard.standingIn && (
							<OwnKeyboardReturn onReturn={softKeyboard.toOwn} />
						)}
					</div>
				)}
			</div>
		);
	}),
);
