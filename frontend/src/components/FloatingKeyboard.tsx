/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import {
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	ChevronUp,
	CornerDownLeft,
	Eye,
	EyeOff,
	Maximize2,
	Minus,
	PanelBottom,
	X,
} from "lucide-react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard } from "./Keyboard";
import { TerminalTextInput } from "./TerminalTextInput";
import { storageKey } from "../utils/app-storage";

export type TabletInputMode = "keyboard" | "input";

const MINIMIZED_KEY = storageKey("floating-keyboard-minimized");
const TRANSPARENT_KEY = storageKey("floating-keyboard-transparent");

type Orientation = "portrait" | "landscape";

const getOrientation = (): Orientation =>
	window.innerWidth >= window.innerHeight ? "landscape" : "portrait";

const getPositionKey = (
	mode: "keyboard" | "input",
	orientation?: Orientation,
) => {
	const orient = orientation ?? getOrientation();
	return storageKey(`floating-keyboard-position-${mode}-${orient}-v3`);
};

interface Position {
	x: number;
	y: number;
}

const getDefaultPosition = (): Position => ({
	x: window.innerWidth / 2 - 200,
	y: window.innerHeight - 300,
});

interface FloatingKeyboardProps {
	visible: boolean;
	onClose: () => void;
	onSend: (char: string) => boolean | undefined;
	onFilePicker?: () => void;
	isUploading?: boolean;
	elevated?: boolean; // Raise z-index above onboarding overlay
	inputMode: TabletInputMode;
	onInputModeChange: (mode: TabletInputMode) => void;
	text: string;
	onTextChange: (text: string) => void;
	inputRef: RefObject<HTMLTextAreaElement | null>;
	/** Puts the keyboard back under the panes. */
	onDock: () => void;
}

export function FloatingKeyboard({
	visible,
	onClose,
	onSend,
	onFilePicker,
	isUploading = false,
	elevated = false,
	inputMode,
	onInputModeChange,
	text,
	onTextChange,
	inputRef,
	onDock,
}: FloatingKeyboardProps) {
	const { t } = useTranslation();

	// Helper to load position for a mode
	const loadPositionForMode = useCallback(
		(mode: "keyboard" | "input"): Position => {
			try {
				const saved = localStorage.getItem(getPositionKey(mode));
				if (saved) return JSON.parse(saved);
			} catch {}
			return getDefaultPosition();
		},
		[],
	);

	// Position state
	const [position, setPosition] = useState<Position>(() =>
		loadPositionForMode("keyboard"),
	);

	// Minimized state
	const [minimized, setMinimized] = useState(() => {
		try {
			return localStorage.getItem(MINIMIZED_KEY) === "true";
		} catch {}
		return false;
	});

	// Transparent state
	const [transparent, setTransparent] = useState(() => {
		try {
			return localStorage.getItem(TRANSPARENT_KEY) === "true";
		} catch {}
		return false;
	});

	// Dragging state
	const [isDragging, setIsDragging] = useState(false);
	const dragOffset = useRef<Position>({ x: 0, y: 0 });
	const containerRef = useRef<HTMLDivElement>(null);

	// Track orientation for position saving
	const [orientation, setOrientation] = useState<Orientation>(getOrientation);
	const positionRef = useRef(position);
	positionRef.current = position;
	// The mode the position on screen belongs to. Each mode keeps a place of its
	// own; on a switch the old one is saved before the new one is loaded, so the
	// position is never written under the other mode's key.
	const inputModeRef = useRef(inputMode);
	useEffect(() => {
		if (inputModeRef.current === inputMode) return;
		localStorage.setItem(
			getPositionKey(inputModeRef.current),
			JSON.stringify(positionRef.current),
		);
		inputModeRef.current = inputMode;
		setPosition(loadPositionForMode(inputMode));
		if (inputMode === "input") setTimeout(() => inputRef.current?.focus(), 50);
	}, [inputMode, loadPositionForMode, inputRef]);

	// Save position to localStorage (mode + orientation specific)
	useEffect(() => {
		localStorage.setItem(
			getPositionKey(inputModeRef.current, orientation),
			JSON.stringify(position),
		);
	}, [position, orientation]);

	// On orientation change, save current position and load position for new orientation
	useEffect(() => {
		const handleOrientationChange = () => {
			const newOrientation = getOrientation();
			setOrientation((prev) => {
				if (prev === newOrientation) return prev;
				// Save current position for old orientation before switching
				localStorage.setItem(
					getPositionKey(inputModeRef.current, prev),
					JSON.stringify(positionRef.current),
				);
				// Load position for new orientation (getPositionKey uses newOrientation via getOrientation())
				const saved = loadPositionForMode(inputModeRef.current);
				setPosition(saved);
				return newOrientation;
			});
		};
		window.addEventListener("resize", handleOrientationChange);
		return () => window.removeEventListener("resize", handleOrientationChange);
	}, [loadPositionForMode]);

	// Save minimized state to localStorage
	useEffect(() => {
		localStorage.setItem(MINIMIZED_KEY, String(minimized));
	}, [minimized]);

	// Save transparent state to localStorage
	useEffect(() => {
		localStorage.setItem(TRANSPARENT_KEY, String(transparent));
	}, [transparent]);

	// Drag start handler
	const handleDragStart = useCallback(
		(e: React.MouseEvent | React.TouchEvent) => {
			e.preventDefault();
			const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
			const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;

			dragOffset.current = {
				x: clientX - position.x,
				y: clientY - position.y,
			};
			setIsDragging(true);
		},
		[position],
	);

	// Drag move/end handlers
	useEffect(() => {
		if (!isDragging) return;

		const handleMove = (e: MouseEvent | TouchEvent) => {
			const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
			const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;

			const newX = clientX - dragOffset.current.x;
			const newY = clientY - dragOffset.current.y;

			// Clamp to viewport
			const maxX =
				window.innerWidth - (containerRef.current?.offsetWidth || 400);
			const maxY =
				window.innerHeight - (containerRef.current?.offsetHeight || 200);

			setPosition({
				x: Math.max(0, Math.min(maxX, newX)),
				y: Math.max(0, Math.min(maxY, newY)),
			});
		};

		const handleEnd = () => {
			setIsDragging(false);
		};

		document.addEventListener("mousemove", handleMove);
		document.addEventListener("mouseup", handleEnd);
		document.addEventListener("touchmove", handleMove);
		document.addEventListener("touchend", handleEnd);

		return () => {
			document.removeEventListener("mousemove", handleMove);
			document.removeEventListener("mouseup", handleEnd);
			document.removeEventListener("touchmove", handleMove);
			document.removeEventListener("touchend", handleEnd);
		};
	}, [isDragging]);

	// Toggle minimized
	const toggleMinimize = useCallback(() => {
		setMinimized((prev) => !prev);
	}, []);

	// Toggle transparent
	const toggleTransparent = useCallback(() => {
		setTransparent((prev) => !prev);
	}, []);

	if (!visible) return null;

	// Minimized mini keyboard with arrow up/down and enter
	if (minimized) {
		const miniKeyClass =
			"p-3 text-th-text hover:bg-th-surface-hover active:bg-th-surface-active transition-colors select-none";
		return (
			<div
				ref={containerRef}
				data-testid="floating-keyboard"
				className={`fixed ${elevated ? "z-[10002]" : "z-[60]"}`}
				style={{ left: position.x, top: position.y }}
			>
				<div
					className="flex items-center bg-th-surface border border-th-border rounded-md shadow-lg cursor-move"
					onMouseDown={handleDragStart}
					onTouchStart={handleDragStart}
				>
					{/* Drag handle + Expand */}
					<div className="flex items-center rounded-l-md">
						<div className="flex items-center gap-0.5 px-2 py-3">
							<div className="w-1 h-4 bg-th-surface-active rounded-full" />
							<div className="w-1 h-4 bg-th-surface-active rounded-full" />
						</div>
						<button
							type="button"
							onClick={toggleMinimize}
							className={`${miniKeyClass} rounded-l-md`}
							onMouseDown={(e) => e.stopPropagation()}
							onTouchStart={(e) => e.stopPropagation()}
						>
							<Maximize2 className="w-5 h-5" />
						</button>
					</div>
					{/* Divider */}
					<div className="w-px h-6 bg-th-surface-active" />
					{/* Arrow Left */}
					<button
						type="button"
						onClick={() => onSend("\x1b[D")}
						className={miniKeyClass}
						onMouseDown={(e) => e.stopPropagation()}
						onTouchStart={(e) => e.stopPropagation()}
					>
						<ChevronLeft className="w-5 h-5" />
					</button>
					{/* Arrow Up */}
					<button
						type="button"
						onClick={() => onSend("\x1b[A")}
						className={miniKeyClass}
						onMouseDown={(e) => e.stopPropagation()}
						onTouchStart={(e) => e.stopPropagation()}
					>
						<ChevronUp className="w-5 h-5" />
					</button>
					{/* Arrow Down */}
					<button
						type="button"
						onClick={() => onSend("\x1b[B")}
						className={miniKeyClass}
						onMouseDown={(e) => e.stopPropagation()}
						onTouchStart={(e) => e.stopPropagation()}
					>
						<ChevronDown className="w-5 h-5" />
					</button>
					{/* Arrow Right */}
					<button
						type="button"
						onClick={() => onSend("\x1b[C")}
						className={miniKeyClass}
						onMouseDown={(e) => e.stopPropagation()}
						onTouchStart={(e) => e.stopPropagation()}
					>
						<ChevronRight className="w-5 h-5" />
					</button>
					{/* Enter */}
					<button
						type="button"
						onClick={() => onSend("\r")}
						className={miniKeyClass}
						onMouseDown={(e) => e.stopPropagation()}
						onTouchStart={(e) => e.stopPropagation()}
					>
						<CornerDownLeft className="w-5 h-5" strokeWidth={1.5} />
					</button>
					{/* Divider */}
					<div className="w-px h-6 bg-th-surface-active" />
					{/* Close */}
					<button
						type="button"
						onClick={onClose}
						className={`${miniKeyClass} text-th-text-secondary hover:text-th-text rounded-r-md`}
						onMouseDown={(e) => e.stopPropagation()}
						onTouchStart={(e) => e.stopPropagation()}
					>
						<X className="w-4 h-4" />
					</button>
				</div>
			</div>
		);
	}

	// Expanded keyboard
	return (
		<div
			ref={containerRef}
			data-testid="floating-keyboard"
			className={`fixed ${elevated ? "z-[10002]" : "z-[60]"} border border-th-tint/[0.08] rounded-lg shadow-2xl overflow-hidden`}
			style={{
				left: position.x,
				top: position.y,
				width: 420,
				backgroundColor: transparent ? "color-mix(in srgb, var(--color-bg) 18%, transparent)" : "var(--color-surface)",
				backdropFilter: transparent ? "blur(1px)" : undefined,
				WebkitBackdropFilter: transparent ? "blur(1px)" : undefined,
			}}
		>
			{/* Header - drag handle with segmented control */}
			<div
				className={`flex items-center justify-between px-3 py-1.5 border-b border-th-tint/[0.06] cursor-move select-none`}
				onMouseDown={handleDragStart}
				onTouchStart={handleDragStart}
			>
				<div className="flex items-center gap-2">
					<div className="flex items-center gap-0.5">
						<div className="w-1 h-3 bg-th-surface-active rounded-full" />
						<div className="w-1 h-3 bg-th-surface-active rounded-full" />
					</div>
					<div
						className="inline-flex bg-th-tint/[0.04] rounded p-0.5 ml-1"
						onMouseDown={(e) => e.stopPropagation()}
						onTouchStart={(e) => e.stopPropagation()}
					>
						<button
							type="button"
							onClick={() => onInputModeChange("keyboard")}
							className={`px-2 py-0.5 text-[10px] rounded font-medium transition-colors ${
								inputMode === "keyboard"
									? "bg-th-tint/[0.08] text-th-text-soft"
									: "text-th-text-faint"
							}`}
						>
							Keyboard
						</button>
						<button
							type="button"
							onClick={() => onInputModeChange("input")}
							className={`px-2 py-0.5 text-[10px] rounded font-medium transition-colors ${
								inputMode === "input"
									? "bg-th-tint/[0.08] text-th-text-soft"
									: "text-th-text-faint"
							}`}
						>
							Input
						</button>
					</div>
				</div>
				<div className="flex items-center gap-0.5">
					<button
					type="button"
					onClick={onDock}
					aria-label={t("softKeyboard.dock")}
					title={t("softKeyboard.dock")}
					className="p-1.5 text-th-text-faint hover:text-th-text-secondary rounded transition-colors"
					onMouseDown={(e) => e.stopPropagation()}
					onTouchStart={(e) => e.stopPropagation()}
				>
					<PanelBottom className="w-3.5 h-3.5" />
				</button>
				{/* Transparent toggle */}
					<button
						type="button"
						onClick={toggleTransparent}
						className={`p-1.5 ${transparent ? "text-th-text" : "text-th-text-faint"} hover:text-th-text-secondary rounded transition-colors`}
						onMouseDown={(e) => e.stopPropagation()}
						onTouchStart={(e) => e.stopPropagation()}
					>
						{transparent ? (
							<Eye className="w-3.5 h-3.5" />
						) : (
							<EyeOff className="w-3.5 h-3.5" />
						)}
					</button>
					<button
						type="button"
						onClick={toggleMinimize}
						className="p-1.5 text-th-text-faint hover:text-th-text-secondary rounded transition-colors"
						onMouseDown={(e) => e.stopPropagation()}
						onTouchStart={(e) => e.stopPropagation()}
					>
						<Minus className="w-3.5 h-3.5" />
					</button>
					<button
						type="button"
						onClick={onClose}
						className="p-1.5 text-th-text-faint hover:text-th-text-secondary rounded transition-colors"
						onMouseDown={(e) => e.stopPropagation()}
						onTouchStart={(e) => e.stopPropagation()}
					>
						<X className="w-3.5 h-3.5" />
					</button>
				</div>
			</div>

			{/* Content */}
			<div className={transparent ? "bg-transparent" : ""}>
				{inputMode === "keyboard" ? (
					<Keyboard
						onSend={onSend}
						onFilePicker={onFilePicker}
						isUploading={isUploading}
						compact={true}
						transparent={transparent}
					/>
				) : (
					<TerminalTextInput
						value={text}
						onChange={onTextChange}
						onSend={onSend}
						onFilePicker={onFilePicker}
						inputRef={inputRef}
					/>
				)}
			</div>
		</div>
	);
}
