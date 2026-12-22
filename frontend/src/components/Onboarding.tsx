/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { keyboardBox, subscribeKeyboardBox } from "../keyboard/on-screen";
import { storageKey } from "../utils/app-storage";
import { clearOf } from "../utils/clear-of";

const ONBOARDING_KEY = storageKey("onboarding-completed");
const ONBOARDING_SESSIONLIST_KEY = storageKey("onboarding-sessionlist-completed");
// Its own key: the main arrives switched on with an update, for people who
// finished the rest of the tutorial long ago.
const ONBOARDING_MAIN_CARD_KEY = storageKey("onboarding-main-card-completed");
const ONBOARDING_MAIN_CHAT_KEY = storageKey("onboarding-main-chat-completed");
// Its own key for the same reason: the lamps and the themes arrived with the
// rebuilt look, after most people had finished the tour.
const ONBOARDING_LAMPS_KEY = storageKey("onboarding-lamps-completed");

interface SpotlightStep {
	// CSS selector for the target element
	target: string;
	// Translation keys
	titleKey: string;
	descriptionKey: string;
	// Tooltip position relative to target
	position: "top" | "bottom" | "left" | "right";
	// Action to execute before showing this step (e.g., 'open-keyboard')
	beforeAction?: string;
	/** Leaves the step out where this is on screen. */
	unless?: string;
	/**
	 * The tour waits, showing nothing and saving nothing, until this step's
	 * target is on screen: without it the tour would be marked done unseen.
	 */
	required?: boolean;
	/** On the last step: what its button does as the tour ends, and its label. */
	finalAction?: { action: string; labelKey: string };
}

/** A tablet's header has the keyboard's button; a phone brings it up from the terminal. */
const HEADER_KEYBOARD = 'button[data-onboarding="keyboard"]';

// Main screen steps (terminal view)
const mainSteps: SpotlightStep[] = [
	{
		target: '[data-onboarding="terminal"]',
		titleKey: "onboarding.step1Title",
		descriptionKey: "onboarding.step1Description",
		position: "bottom",
	},
	{
		target: '[data-onboarding="session-list"]',
		titleKey: "onboarding.step2Title",
		descriptionKey: "onboarding.step2Description",
		position: "left",
	},
	{
		target: '[data-onboarding="dashboard"]',
		titleKey: "onboarding.step3Title",
		descriptionKey: "onboarding.step3Description",
		position: "left",
	},
	{
		target: '[data-onboarding="file-browser"]',
		titleKey: "onboarding.step4Title",
		descriptionKey: "onboarding.step4Description",
		position: "bottom",
	},
	{
		target: '[data-onboarding="conversation"]',
		titleKey: "onboarding.step5Title",
		descriptionKey: "onboarding.step5Description",
		position: "bottom",
	},
	{
		target: '[data-onboarding="terminal"]',
		titleKey: "onboarding.step6Title",
		descriptionKey: "onboarding.step6Description",
		position: "bottom",
		beforeAction: "open-keyboard",
		unless: HEADER_KEYBOARD,
	},
	{
		target: HEADER_KEYBOARD,
		titleKey: "onboarding.step6Title",
		descriptionKey: "onboarding.keyboardButtonDescription",
		position: "bottom",
		beforeAction: "open-keyboard",
		unless: ":root:not(:has(" + HEADER_KEYBOARD + "))",
	},
	{
		target: '[data-onboarding="reload"]',
		titleKey: "onboarding.step7Title",
		descriptionKey: "onboarding.step7Description",
		position: "bottom",
	},
	{
		// The phone's header keeps files, reload and the rest behind this, so the
		// two steps above find nothing there and are skipped.
		target: '[data-onboarding="phone-menu"]',
		titleKey: "onboarding.phoneMenuTitle",
		descriptionKey: "onboarding.phoneMenuDescription",
		position: "bottom",
	},
	{
		target: '[data-onboarding="move-block"]',
		titleKey: "onboarding.moveBlockTitle",
		descriptionKey: "onboarding.moveBlockDescription",
		position: "bottom",
	},
];

const lampsSteps: SpotlightStep[] = [
	{
		// The first row of the list or of the board, whichever is showing.
		target: '[data-onboarding="session-item"], [data-board-row]',
		titleKey: "onboarding.lampsTitle",
		descriptionKey: "onboarding.lampsDescription",
		position: "bottom",
		required: true,
	},
	{
		target: '[data-onboarding="settings"]',
		titleKey: "onboarding.themesTitle",
		descriptionKey: "onboarding.themesDescription",
		position: "bottom",
	},
];

// Session list screen steps
const sessionListSteps: SpotlightStep[] = [
	{
		target: '[data-onboarding="main-card"]',
		titleKey: "onboarding.mainCardTitle",
		descriptionKey: "onboarding.mainCardDescription",
		position: "bottom",
	},
	{
		target: '[data-onboarding="session-item"]',
		titleKey: "onboarding.sessionItemTitle",
		descriptionKey: "onboarding.sessionItemDescription",
		position: "left",
	},
	{
		target: '[data-onboarding="new-session"]',
		titleKey: "onboarding.newSessionTitle",
		descriptionKey: "onboarding.newSessionDescription",
		position: "left",
	},
	{
		target: '[data-onboarding="history-tab"]',
		titleKey: "onboarding.historyTabTitle",
		descriptionKey: "onboarding.historyTabDescription",
		position: "left",
	},
	{
		target: '[data-onboarding="dashboard-tab"]',
		titleKey: "onboarding.dashboardTabTitle",
		descriptionKey: "onboarding.dashboardTabDescription",
		position: "left",
	},
];

const mainCardSteps: SpotlightStep[] = [
	{
		target: '[data-onboarding="main-card"]',
		titleKey: "onboarding.mainCardTitle",
		descriptionKey: "onboarding.mainCardDescription",
		position: "bottom",
	},
];

/**
 * A first visit lands on the main's chat. The tour says what the main and its
 * spaces are, and ends by opening the workspace list, where the list's own
 * tour takes over: without that, nothing on the chat leads there.
 */
const mainChatSteps: SpotlightStep[] = [
	{
		target: '[data-onboarding="main-chat"]',
		titleKey: "onboarding.mainChatTitle",
		descriptionKey: "onboarding.mainChatDescription",
		position: "bottom",
	},
	{
		target: '[data-onboarding="spaces"]',
		titleKey: "onboarding.spacesTitle",
		descriptionKey: "onboarding.spacesDescription",
		position: "right",
	},
	{
		target: '[data-onboarding="session-list"]',
		titleKey: "onboarding.workspaceListTitle",
		descriptionKey: "onboarding.workspaceListDescription",
		position: "bottom",
		finalAction: { action: "open-session-list", labelKey: "onboarding.openList" },
	},
];

const STEPS = {
	main: null,
	sessionList: sessionListSteps,
	mainCard: mainCardSteps,
	mainChat: mainChatSteps,
	lamps: lampsSteps,
} as const;
const COMPLETED_KEY = {
	main: ONBOARDING_KEY,
	sessionList: ONBOARDING_SESSIONLIST_KEY,
	mainCard: ONBOARDING_MAIN_CARD_KEY,
	mainChat: ONBOARDING_MAIN_CHAT_KEY,
	lamps: ONBOARDING_LAMPS_KEY,
} as const;

interface SpotlightRect {
	top: number;
	left: number;
	width: number;
	height: number;
}

type OnboardingType = keyof typeof COMPLETED_KEY;

interface OnboardingProps {
	onComplete: () => void;
	type?: OnboardingType;
	onStepAction?: (action: string) => void;
}

export function Onboarding({
	onComplete,
	type = "main",
	onStepAction,
}: OnboardingProps) {
	const { t } = useTranslation();
	const [currentStep, setCurrentStep] = useState(0);
	const [targetRect, setTargetRect] = useState<SpotlightRect | null>(null);
	const [isReady, setIsReady] = useState(false);

	// Get steps based on type
	const stepsForType = STEPS[type] ?? mainSteps;

	// Filter steps to only include those with existing target elements
	const [availableSteps, setAvailableSteps] = useState<SpotlightStep[]>([]);

	useEffect(() => {
		// Reset state when type changes
		setCurrentStep(0);
		setAvailableSteps([]);
		setIsReady(false);
		setTargetRect(null);

		// Retry until we find at least one element (for loading screens)
		let retryCount = 0;
		const maxRetries = 20; // 20 * 200ms = 4 seconds max
		let cancelled = false;

		const tryFindElements = () => {
			if (cancelled) return;

			const found = (s: SpotlightStep) => document.querySelector(s.target) !== null;
			if (stepsForType.some((s) => s.required && !found(s))) {
				// A board, an empty list or the history tab: try again later.
				setTimeout(tryFindElements, 1000);
				return;
			}
			const filtered = stepsForType.filter(
				(s) =>
					!(s.unless && document.querySelector(s.unless)) &&
					(found(s) || (s.beforeAction != null && onStepAction != null)),
			);
			if (filtered.length > 0) {
				if (!cancelled) {
					setAvailableSteps(filtered);
				}
			} else if (retryCount >= maxRetries) {
				// No elements found after max retries - auto-complete onboarding
				if (!cancelled) {
					onComplete();
				}
			} else {
				retryCount++;
				setTimeout(tryFindElements, 200);
			}
		};

		// Initial delay then start trying
		const timer = setTimeout(tryFindElements, 200);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [stepsForType, onStepAction, onComplete]);

	const step = availableSteps[currentStep];
	const tooltipRef = useRef<HTMLDivElement>(null);
	const [tooltipHeight, setTooltipHeight] = useState(180);
	const [keyboard, setKeyboard] = useState(keyboardBox);
	useEffect(() => {
		const read = () => {
			const now = keyboardBox();
			setKeyboard((was) =>
				was && now && was.left === now.left && was.top === now.top && was.right === now.right && was.bottom === now.bottom
					? was
					: now,
			);
		};
		read();
		return subscribeKeyboardBox(read);
	}, []);
	useLayoutEffect(() => {
		const h = tooltipRef.current?.offsetHeight;
		if (h) setTooltipHeight(h);
	});
	const isLastStep = currentStep === availableSteps.length - 1;
	// Whichever tour comes first opens by saying why the terms are English.
	const [firstTour] = useState(() => Object.values(COMPLETED_KEY).every((key) => !localStorage.getItem(key)));

	// Save completion and cleanup
	const handleComplete = useCallback(() => {
		onStepAction?.("cleanup");
		localStorage.setItem(COMPLETED_KEY[type], "true");
		onComplete();
	}, [onStepAction, type, onComplete]);

	// Find and measure the target element (for resize)
	const updateTargetRect = useCallback(() => {
		if (!step) return;
		const element = document.querySelector(step.target);
		if (element) {
			const rect = element.getBoundingClientRect();
			setTargetRect({
				top: rect.top,
				left: rect.left,
				width: rect.width,
				height: rect.height,
			});
			setIsReady(true);
		}
	}, [step]);

	// Find target on step change (with beforeAction support for keyboard etc.)
	useEffect(() => {
		setIsReady(false);
		setTargetRect(null); // Clear old target to show loading during transition
		if (!step) return;

		let cancelled = false;
		let actionTriggered = false;
		let retries = 0;
		const maxRetries = 10;

		const tryFind = () => {
			if (cancelled) return;

			// Execute beforeAction first (e.g., open keyboard) before looking for target
			if (step.beforeAction && onStepAction && !actionTriggered) {
				onStepAction(step.beforeAction);
				actionTriggered = true;
				setTimeout(tryFind, 200);
				return;
			}

			const element = document.querySelector(step.target);
			if (element) {
				const rect = element.getBoundingClientRect();
				setTargetRect({
					top: rect.top,
					left: rect.left,
					width: rect.width,
					height: rect.height,
				});
				setIsReady(true);
				return;
			}

			retries++;
			if (retries < maxRetries) {
				setTimeout(tryFind, 200);
			} else {
				// Skip this step
				if (!cancelled) {
					setCurrentStep((prev) => prev + 1);
				}
			}
		};

		const timer = setTimeout(tryFind, 100);

		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [step, onStepAction]);

	// Handle step overflow (skipped past last step)
	useEffect(() => {
		if (availableSteps.length > 0 && currentStep >= availableSteps.length) {
			handleComplete();
		}
	}, [currentStep, availableSteps.length, handleComplete]);

	// Update position on window resize
	useEffect(() => {
		window.addEventListener("resize", updateTargetRect);
		return () => window.removeEventListener("resize", updateTargetRect);
	}, [updateTargetRect]);

	const handleNext = () => {
		if (currentStep < availableSteps.length - 1) {
			setCurrentStep(currentStep + 1);
		} else {
			handleComplete();
			if (step.finalAction) onStepAction?.(step.finalAction.action);
		}
	};

	const handleSkip = () => {
		handleComplete();
	};

	// Calculate tooltip position
	const getTooltipStyle = (): React.CSSProperties => {
		if (!targetRect) return { opacity: 0 };

		const padding = 16;
		const bottomPadding = 48; // Extra padding for mobile navigation bar
		const tooltipWidth = 280;
		const viewportWidth = window.innerWidth;
		const viewportHeight = window.visualViewport?.height || window.innerHeight;

		// On mobile (narrow screens) or large targets, always center the tooltip
		const isMobile = viewportWidth < 640;
		const targetArea = targetRect.width * targetRect.height;
		const viewportArea = viewportWidth * viewportHeight;
		const isLargeTarget = targetArea > viewportArea * 0.5;

		let top = 0;
		let left = 0;

		if (isMobile || isLargeTarget) {
			// Center tooltip in viewport
			top = (viewportHeight - tooltipHeight) / 2;
			left = (viewportWidth - tooltipWidth) / 2;
		} else {
			switch (step.position) {
				case "top":
					top = targetRect.top - tooltipHeight - padding;
					left = targetRect.left + (targetRect.width - tooltipWidth) / 2;
					break;
				case "bottom":
					top = targetRect.top + targetRect.height + padding;
					left = targetRect.left + (targetRect.width - tooltipWidth) / 2;
					break;
				case "left":
					top = targetRect.top + (targetRect.height - tooltipHeight) / 2;
					left = targetRect.left - tooltipWidth - padding;
					break;
				case "right":
					top = targetRect.top + (targetRect.height - tooltipHeight) / 2;
					left = targetRect.left + targetRect.width + padding;
					break;
			}

			// For keyboard steps, position tooltip in upper area to avoid keyboard overlap
			if (step.beforeAction === "open-keyboard") {
				top = padding * 2;
				left = (viewportWidth - tooltipWidth) / 2;
			}

			// Keep tooltip within viewport
			if (left < padding) left = padding;
			if (left + tooltipWidth > viewportWidth - padding) {
				left = viewportWidth - tooltipWidth - padding;
			}
			if (top < padding) top = padding;
			if (top + tooltipHeight > viewportHeight - bottomPadding) {
				top = viewportHeight - tooltipHeight - bottomPadding;
			}
		}

		// Under the keyboard its buttons could not be pressed, and over it it
		// would hide what the step is about.
		if (keyboard) {
			({ left, top } = clearOf(
				{ left, top, width: tooltipWidth, height: tooltipHeight },
				keyboard,
				{ width: viewportWidth, height: viewportHeight },
				padding,
			));
		}

		return {
			position: "fixed",
			top: `${top}px`,
			left: `${left}px`,
			width: `${tooltipWidth}px`,
			zIndex: 10001,
			opacity: isReady ? 1 : 0,
			transition: "opacity 0.2s ease-in-out",
		};
	};

	// Wait for steps to be filtered and ready
	if (availableSteps.length === 0 || !step) {
		// A tour waiting on a step it must show stays out of the way meanwhile.
		if (stepsForType.some((s) => s.required)) return null;
		// Show loading state briefly
		return (
			<div className="fixed inset-0 bg-[var(--color-overlay)] z-[10000] flex items-center justify-center">
				<div className="text-th-text">{t("common.loading")}</div>
			</div>
		);
	}

	if (!isReady && !targetRect) {
		// Show loading state briefly
		return (
			<div className="fixed inset-0 bg-[var(--color-overlay)] z-[10000] flex items-center justify-center">
				<div className="text-th-text">{t("common.loading")}</div>
			</div>
		);
	}

	return (
		<>
			{/* Overlay with spotlight hole */}
			<div
				className="fixed inset-0 z-[10000] pointer-events-auto"
				onClick={handleNext}
			>
				<svg
					aria-hidden="true"
					width="100%"
					height="100%"
					className="absolute inset-0"
				>
					<defs>
						<mask id="spotlight-mask">
							<rect width="100%" height="100%" fill="white" />
							{targetRect && (
								<rect
									x={targetRect.left - 4}
									y={targetRect.top - 4}
									width={targetRect.width + 8}
									height={targetRect.height + 8}
									rx="8"
									fill="black"
								/>
							)}
						</mask>
					</defs>
					<rect
						width="100%"
						height="100%"
						fill="rgba(0, 0, 0, 0.75)"
						mask="url(#spotlight-mask)"
					/>
				</svg>

				{/* Highlight border around target */}
				{targetRect && (
					<div
						className="absolute border-2 border-key rounded-md pointer-events-none animate-pulse"
						style={{
							top: targetRect.top - 4,
							left: targetRect.left - 4,
							width: targetRect.width + 8,
							height: targetRect.height + 8,
						}}
					/>
				)}
			</div>

			{/* Tooltip */}
			<div
				ref={tooltipRef}
				data-testid="onboarding-tooltip"
				style={getTooltipStyle()}
				className="bg-th-surface rounded-xl shadow-2xl overflow-hidden pointer-events-auto"
				onClick={(e) => e.stopPropagation()}
			>
				{/* Progress indicator */}
				<div className="flex gap-1 p-3 justify-center bg-th-bg/50">
					{availableSteps.map((_, index) => (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: progress dots; one per step in fixed order
							key={index}
							className={`h-1 rounded-full transition-all ${
								index === currentStep
									? "w-6 bg-key"
									: index < currentStep
										? "w-2 bg-key/50"
										: "w-2 bg-th-surface-active"
							}`}
						/>
					))}
				</div>

				{/* Content */}
				<div className="px-4 py-3">
					<h2 className="text-lg font-bold text-th-text mb-2">
						{t(step.titleKey)}
					</h2>
					<p className="text-th-text-secondary text-sm leading-relaxed">
						{t(step.descriptionKey)}
					</p>
					{firstTour && currentStep === 0 && (
						<p className="mt-2 text-th-text-muted text-sm leading-relaxed">{t("onboarding.termsNote")}</p>
					)}
				</div>

				{/* Actions */}
				<div className="flex gap-2 p-3 border-t border-th-border">
					<button
						type="button"
						onClick={handleSkip}
						className="flex-1 py-2 text-sm text-th-text-secondary hover:text-th-text transition-colors"
					>
						{t("onboarding.skip")}
					</button>
					<button
						type="button"
						onClick={handleNext}
						className="flex-1 py-2 bg-key hover:opacity-90 text-key-text rounded-md text-sm font-medium transition-colors"
					>
						{isLastStep
							? t(step.finalAction?.labelKey ?? "onboarding.start")
							: t("onboarding.next")}
					</button>
				</div>
			</div>
		</>
	);
}

export function useOnboarding() {
	// Check localStorage synchronously to avoid flash
	// ?skipOnboarding=true query parameter skips onboarding (for automated testing)
	const skipParam =
		new URLSearchParams(window.location.search).get("skipOnboarding") ===
		"true";

	const [showOnboarding, setShowOnboarding] = useState(() => {
		if (skipParam) return false;
		const completed = localStorage.getItem(ONBOARDING_KEY);
		return !completed;
	});

	const [showSessionListOnboarding, setShowSessionListOnboarding] = useState(
		() => {
			if (skipParam) return false;
			const completed = localStorage.getItem(ONBOARDING_SESSIONLIST_KEY);
			return !completed;
		},
	);

	const [showMainCardOnboarding, setShowMainCardOnboarding] = useState(
		() => !skipParam && !localStorage.getItem(ONBOARDING_MAIN_CARD_KEY),
	);

	const completeOnboarding = useCallback(() => {
		setShowOnboarding(false);
	}, []);

	const [showMainChatOnboarding, setShowMainChatOnboarding] = useState(
		() => !skipParam && !localStorage.getItem(ONBOARDING_MAIN_CHAT_KEY),
	);

	const [showLampsOnboarding, setShowLampsOnboarding] = useState(
		() => !skipParam && !localStorage.getItem(ONBOARDING_LAMPS_KEY),
	);

	// The list's tour shows the main's card among its steps, so finishing it is
	// finishing that tour too. The lamps have a tour of their own that follows.
	const completeSessionListOnboarding = useCallback(() => {
		localStorage.setItem(ONBOARDING_MAIN_CARD_KEY, "true");
		setShowSessionListOnboarding(false);
		setShowMainCardOnboarding(false);
	}, []);

	const completeLampsOnboarding = useCallback(() => {
		setShowLampsOnboarding(false);
	}, []);

	const completeMainChatOnboarding = useCallback(() => {
		setShowMainChatOnboarding(false);
	}, []);

	const completeMainCardOnboarding = useCallback(() => {
		setShowMainCardOnboarding(false);
	}, []);

	const resetOnboarding = useCallback(() => {
		localStorage.removeItem(ONBOARDING_KEY);
		localStorage.removeItem(ONBOARDING_SESSIONLIST_KEY);
		localStorage.removeItem(ONBOARDING_MAIN_CARD_KEY);
		localStorage.removeItem(ONBOARDING_MAIN_CHAT_KEY);
		localStorage.removeItem(ONBOARDING_LAMPS_KEY);
		setShowMainChatOnboarding(true);
		setShowLampsOnboarding(true);
		setShowOnboarding(true);
		setShowSessionListOnboarding(true);
		setShowMainCardOnboarding(true);
	}, []);

	return {
		showOnboarding,
		completeOnboarding,
		showSessionListOnboarding,
		completeSessionListOnboarding,
		showMainCardOnboarding,
		completeMainCardOnboarding,
		showMainChatOnboarding,
		completeMainChatOnboarding,
		showLampsOnboarding,
		completeLampsOnboarding,
		resetOnboarding,
	};
}
