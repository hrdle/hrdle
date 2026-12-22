import { Keyboard } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useModelDownload } from "./kana-kanji";
import { type PutAway, usePutAwayLearned } from "./put-away";

/**
 * How to put this keyboard away, at the right end of its band beside what
 * scrolls there, until it has been done that way a few times. The model's
 * download has the same place, and goes first: it is over soon.
 * `index.css` hides it for a field with no screen beside it to swipe
 * (`data-no-swipe-room`).
 */
export function PutAwayHint({ way }: { way: PutAway }) {
	const { t } = useTranslation();
	const learned = usePutAwayLearned(way);
	const download = useModelDownload();
	if (learned || download) return null;
	return (
		<span
			data-put-away-hint={way}
			className="ml-1 flex shrink-0 items-center gap-1 in-data-tiny-keyboard:hidden border-l border-th-border py-0.5 pr-2.5 pl-2 text-caption text-th-text-muted whitespace-nowrap"
		>
			{way === "button" && <Keyboard className="h-3.5 w-3.5" role="img" aria-label={t("softKeyboard.putAwayButtonIcon")} />}
			{t(way === "button" ? "softKeyboard.putAwayButton" : "softKeyboard.putAwaySwipe")}
		</span>
	);
}
