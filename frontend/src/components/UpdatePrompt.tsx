import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useServiceWorkerUpdate } from "../hooks/useServiceWorkerUpdate";
import { Button } from "./ui/Button";

/**
 * Asks before reloading onto a new release, and keeps saying so if waved away.
 *
 * At the top, not the bottom. Every layout puts something it needs at the
 * bottom edge - the input bar, the chat's composer - so a bottom sheet covered
 * the control the person was reaching for, and waving it away to get at that
 * control used to also throw away the only sign the page was on an old build.
 * On a phone it starts under the header and the block tabs
 * (`--phone-chrome-bottom`, set by the pane on screen), which hold back, the
 * session and its menu.
 *
 * Mounted next to <App /> so every layout gets it from one place.
 */
export function UpdatePrompt() {
	const { t } = useTranslation();
	const { updateAvailable, dismissed, dismiss, reload } = useServiceWorkerUpdate();

	if (!updateAvailable) return null;

	// z-10010 keeps it above every other overlay — onboarding and the elevated
	// floating keyboard both sit at z-10000+ and would swallow the clicks.
	// No top inset here: `#root` carries it, and its `translateY` is what a
	// `position: fixed` child is positioned against - see layout-insets.test.ts.
	const frame =
		"fixed inset-x-0 top-[var(--phone-chrome-bottom,0px)] z-[10010] flex justify-center px-3 pt-2 pointer-events-none";

	// Waved away: what is left says the page is old and reloads on a tap. Small
	// enough to ignore, present enough that nobody wonders why a fix is missing.
	if (dismissed) {
		return (
			<div className={frame}>
				<button
					type="button"
					onClick={reload}
					className="pointer-events-auto flex min-h-tap items-center gap-1.5 rounded-full border border-th-border bg-th-surface/90 px-4 text-caption text-th-text-soft shadow-float backdrop-blur"
				>
					<RefreshCw className="h-3 w-3" />
					{t("update.pending", "更新あり")}
				</button>
			</div>
		);
	}

	return (
		<div role="alertdialog" aria-labelledby="hrdle-update-title" className={frame}>
			<div className="pointer-events-auto w-full max-w-md rounded-card border border-th-border bg-th-surface px-4 py-3 shadow-sheet">
				<p id="hrdle-update-title" className="text-body font-semibold text-th-text">
					{t("update.available")}
				</p>
				<p className="mt-1 text-caption text-th-text-secondary">{t("update.description")}</p>
				<div className="mt-3 flex justify-end gap-2">
					<Button variant="quiet" onClick={dismiss}>
						{t("update.later")}
					</Button>
					<Button variant="primary" onClick={reload}>
						{t("update.reload")}
					</Button>
				</div>
			</div>
		</div>
	);
}
