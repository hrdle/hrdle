import { createContext, type ReactNode, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useWorkspaces } from "../hooks/useWorkspaces";
import { workspaceGroups, workspaceGroupKey } from "../utils/workspace-groups";
import type { BoardGroup } from "../../../shared/board-groups";
import { Lamp } from "./Lamp";

/** Each workspace's group, keyed by `workspaceGroupKey`; null outside a provider. */
const WorkspaceGroupsContext = createContext<ReadonlyMap<string, BoardGroup> | null>(null);

/**
 * The session list's states for the links in a conversation. A provider of its
 * own, so a sessions push re-renders the links and not the transcript around
 * them: `children` is the same element on every render here.
 */
export function WorkspaceGroupsProvider({ children }: { children: ReactNode }) {
	const { sessions } = useWorkspaces();
	const groups = workspaceGroups(sessions);
	// A push carries every session's whole record, so most pushes change no
	// group; the map is kept until one does.
	const signature = [...groups].map(([k, g]) => `${k}=${g}`).join("|");
	// biome-ignore lint/correctness/useExhaustiveDependencies: the signature is the map's content
	const value = useMemo(() => groups, [signature]);
	return <WorkspaceGroupsContext.Provider value={value}>{children}</WorkspaceGroupsContext.Provider>;
}

/**
 * A link to a workspace in the main's words, drawn as that session's chip: its
 * lamp, then the name as it was written. A session the list does not hold
 * (closed, or on a peer not reached yet) is a chip without a lamp, since a
 * dark lamp would claim it is idle.
 */
export function WorkspaceLinkChip({
	workspaceId,
	peerId,
	href,
	onClick,
	children,
}: {
	workspaceId: string;
	peerId?: string;
	href?: string;
	onClick: (e: React.MouseEvent<HTMLAnchorElement>) => void;
	children?: ReactNode;
}) {
	const { t } = useTranslation();
	const group = useContext(WorkspaceGroupsContext)?.get(workspaceGroupKey(workspaceId, peerId));
	return (
		<a
			href={href}
			onClick={onClick}
			data-testid="chat-workspace-chip"
			data-group={group}
			className="mx-0.5 inline-flex max-w-full items-center gap-1.5 rounded-chip border border-cv-border bg-cv-surface px-2 py-px align-[-0.2em] font-medium text-[0.875em] text-cv-text no-underline hover:bg-cv-surface-hover"
		>
			{group && <Lamp variant="single" size="sm" state={group} label={t(`board.${group}`)} />}
			<span className="min-w-0 truncate">{children}</span>
		</a>
	);
}
