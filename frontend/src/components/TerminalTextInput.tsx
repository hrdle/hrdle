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
import { type RefObject, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { storageKey } from "../utils/app-storage";
import { bracketedPaste } from "../utils/terminal-paste";

const MAX_HISTORY = 50;
const HISTORY_KEY = storageKey("input-history");

function loadHistory(): string[] {
	try {
		return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
	} catch {
		return [];
	}
}

const BUTTON =
	"h-[44px] w-[44px] flex items-center justify-center rounded-md bg-th-tint/[0.06] text-th-text-secondary active:bg-th-tint/[0.1]";

interface TerminalTextInputProps {
	value: string;
	onChange: (value: string) => void;
	onSend: (data: string) => boolean | undefined;
	onFilePicker?: () => void;
	inputRef: RefObject<HTMLTextAreaElement | null>;
	/** Most rows the field grows to before it scrolls. */
	maxRows?: number;
}

/**
 * Text written with the system keyboard and sent to the pane: Enter twice
 * sends, so a line can be finished in the IME and Enter pressed once more.
 */
export function TerminalTextInput({
	value,
	onChange,
	onSend,
	onFilePicker,
	inputRef,
	maxRows = 5,
}: TerminalTextInputProps) {
	const { t } = useTranslation();
	const [showHistory, setShowHistory] = useState(false);
	const historyRef = useRef<string[]>(loadHistory());

	const addToHistory = (text: string) => {
		const history = historyRef.current;
		const idx = history.indexOf(text);
		if (idx !== -1) history.splice(idx, 1);
		history.unshift(text);
		if (history.length > MAX_HISTORY) history.pop();
		try {
			localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
		} catch {}
	};

	const sendText = (text: string) => {
		// onSend is false when the terminal is mid-reconnect or there is no active
		// pane: the text stays, so it can be sent again rather than lost.
		if (text) {
			const res = text.includes("\n") ? onSend(bracketedPaste(text)) : onSend(text);
			if (res === false) return;
			addToHistory(text);
		}
		if (onSend("\r") === false) return;
		onChange("");
		setShowHistory(false);
	};

	const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Enter" && !e.nativeEvent.isComposing) {
			if (value.endsWith("\n")) {
				e.preventDefault();
				sendText(value.replace(/\n$/, ""));
			}
		} else if (e.key === "Backspace" && !value && !e.nativeEvent.isComposing) {
			e.preventDefault();
			onSend("\x7f");
		} else if (!value && !e.nativeEvent.isComposing) {
			const arrowKeys: Record<string, string> = {
				ArrowUp: "\x1b[A",
				ArrowDown: "\x1b[B",
				ArrowLeft: "\x1b[D",
				ArrowRight: "\x1b[C",
			};
			if (arrowKeys[e.key]) {
				e.preventDefault();
				onSend(arrowKeys[e.key]);
			}
		}
	};

	return (
		<div className="p-2.5">
			{showHistory && historyRef.current.length > 0 && (
				<div className="max-h-28 overflow-y-auto border border-th-tint/[0.06] rounded-md bg-th-bg mb-2">
					{historyRef.current.map((item, i) => (
						<button
							type="button"
							// biome-ignore lint/suspicious/noArrayIndexKey: history may contain duplicates; composite index keeps uniqueness
							key={`${i}-${item}`}
							onClick={() => {
								onChange(item);
								setShowHistory(false);
								inputRef.current?.focus();
							}}
							className="w-full text-left px-3 py-2 text-[12px] text-th-text-soft hover:bg-th-tint/[0.06] border-b border-th-tint/[0.04] last:border-b-0 truncate transition-colors"
						>
							{item}
						</button>
					))}
				</div>
			)}

			<textarea
				ref={inputRef}
				inputMode="text"
				lang="ja"
				value={value}
				onChange={(e) => onChange(e.target.value)}
				onKeyDown={handleKeyDown}
				autoCapitalize="off"
				autoCorrect="off"
				autoComplete="off"
				spellCheck={false}
				placeholder={t("softKeyboard.enterTwice")}
				rows={Math.min(Math.max(value.split("\n").length, 1), maxRows)}
				className="w-full px-3 py-2 bg-th-bg border border-th-tint/[0.08] rounded-md text-[13px] text-th-text placeholder:text-th-text-faint focus:outline-none focus:border-blue-500/50 resize-none mb-1.5"
				style={{ fontSize: "16px" }}
			/>

			<div className="flex items-center gap-1.5">
				<button
					type="button"
					onClick={() => {
						historyRef.current = loadHistory();
						setShowHistory((prev) => !prev);
					}}
					className={`h-[44px] w-[44px] flex items-center justify-center rounded-md transition-colors ${
						showHistory
							? "bg-blue-600 text-white"
							: "bg-th-tint/[0.06] text-th-text-secondary active:bg-th-tint/[0.1]"
					}`}
				>
					<Clock className="w-4 h-4" />
				</button>
				{onFilePicker && (
					<button
						type="button"
						onClick={onFilePicker}
						className={BUTTON}
						data-onboarding="image-upload"
					>
						<FileText className="w-4 h-4" />
					</button>
				)}
				{value && (
					<button
						type="button"
						onClick={() => {
							onChange("");
							inputRef.current?.focus();
						}}
						className={`${BUTTON} !text-th-text-muted`}
					>
						<X className="w-4 h-4" />
					</button>
				)}

				<div className="flex-1" />

				<button type="button" onClick={() => onSend("\x1b[D")} className={BUTTON}>
					<ChevronLeft className="w-4 h-4" />
				</button>
				<button type="button" onClick={() => onSend("\x1b[A")} className={BUTTON}>
					<ChevronUp className="w-4 h-4" />
				</button>
				<button type="button" onClick={() => onSend("\x1b[B")} className={BUTTON}>
					<ChevronDown className="w-4 h-4" />
				</button>
				<button type="button" onClick={() => onSend("\x1b[C")} className={BUTTON}>
					<ChevronRight className="w-4 h-4" />
				</button>
				<button
					type="button"
					onClick={() => sendText(value)}
					className="h-[44px] w-[44px] flex items-center justify-center rounded-md bg-blue-600 active:bg-blue-700 text-white"
				>
					<CornerDownLeft className="w-4 h-4" strokeWidth={1.5} />
				</button>
			</div>
		</div>
	);
}
