import { LayoutGrid } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SpaceSummary } from "../../../../shared/types";
import { useAuthBlobUrl } from "../../hooks/useAuthBlobUrl";
import { useSpaceSummary } from "../../hooks/useSpaceSummary";
import { API_BASE } from "../../services/api";
import { requestOpenSpaces, spaceScreenshotPath } from "../../utils/spaces";

/** A space's saved picture, or nothing. Fetched with the token, as `<img>` cannot send it. */
export function SpaceThumbnail({
	space,
	peerId,
	className,
}: {
	space: SpaceSummary;
	peerId?: string;
	className: string;
}) {
	const src = useAuthBlobUrl(
		space.screenshotAt ? `${API_BASE}${spaceScreenshotPath(space.name, space.screenshotAt, peerId)}` : null,
	);
	if (!src) return null;
	return <img src={src} alt="" className={className} />;
}

/**
 * What a link to a space in the chat looks like underneath it: its picture,
 * then its title and description beside an Open key, opening the space on a
 * tap. The link in the sentence stays as it was written.
 */
export function SpacePreviewCard({ name, peerId }: { name: string; peerId?: string }) {
	const { t } = useTranslation();
	const space = useSpaceSummary(name, peerId);
	if (!space) return null;
	return (
		<button
			type="button"
			onClick={() => requestOpenSpaces(space.name, peerId)}
			data-testid="chat-space-card"
			className="mt-2 block w-full max-w-[420px] overflow-hidden rounded-card border border-cv-border bg-cv-surface text-left transition-colors hover:bg-cv-surface-hover"
		>
			{space.screenshotAt ? (
				<SpaceThumbnail
					space={space}
					peerId={peerId}
					className="block h-[132px] w-full border-cv-border border-b bg-cv-bg object-cover object-top"
				/>
			) : null}
			<span className="flex items-center gap-2.5 px-3 py-2.5">
				{!space.screenshotAt && (
					<LayoutGrid className="h-4 w-4 shrink-0 text-cv-text-muted" aria-hidden="true" />
				)}
				<span className="min-w-0 flex-1">
					<span className="block truncate font-semibold text-[15px] text-cv-text">{space.title}</span>
					{space.description && (
						<span className="block truncate text-[12.5px] text-cv-text-muted">{space.description}</span>
					)}
				</span>
				<span className="flex h-9 shrink-0 items-center rounded-control bg-key px-3.5 font-semibold text-[13.5px] text-key-text">
					{t("spaces.open")}
				</span>
			</span>
		</button>
	);
}
