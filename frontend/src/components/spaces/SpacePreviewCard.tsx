import { LayoutGrid } from "lucide-react";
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
 * title and description, opening the space on a tap. The link in the sentence
 * stays as it was written.
 */
export function SpacePreviewCard({ name, peerId }: { name: string; peerId?: string }) {
	const space = useSpaceSummary(name, peerId);
	if (!space) return null;
	return (
		<button
			type="button"
			onClick={() => requestOpenSpaces(space.name, peerId)}
			data-testid="chat-space-card"
			className="mt-2 block w-full max-w-[300px] overflow-hidden rounded-xl border border-cv-border bg-cv-surface text-left transition-colors hover:bg-cv-surface-hover"
		>
			{space.screenshotAt ? (
				<SpaceThumbnail
					space={space}
					peerId={peerId}
					className="block h-44 w-full border-b border-cv-border object-cover object-top"
				/>
			) : null}
			<span className="flex items-start gap-2 px-3 py-2.5">
				<LayoutGrid className="mt-0.5 h-4 w-4 shrink-0 text-cv-text-muted" aria-hidden="true" />
				<span className="min-w-0">
					<span className="block truncate text-[14px] font-medium text-cv-text">{space.title}</span>
					{space.description && (
						<span className="mt-0.5 block line-clamp-2 text-[12px] leading-snug text-cv-text-muted">
							{space.description}
						</span>
					)}
				</span>
			</span>
		</button>
	);
}
