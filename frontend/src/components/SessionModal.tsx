import { useCallback, useEffect, useState } from "react";
import type { SessionResponse } from "../../../shared/types";
import { DashboardPanel } from "./DashboardPanel";
import { requestOpenSettings } from "../utils/settings-open";
import { WorkspaceList } from "./WorkspaceList";

interface SessionModalProps {
	isOpen: boolean;
	onClose: () => void;
	onSelectSession: (session: SessionResponse) => void;
	onSelectPane?: (session: SessionResponse, blockId: string) => void;
	/** The session open behind the picker (`peerId:id`). */
	activeSessionKey?: string | null;
}

export function SessionModal({
	isOpen,
	onClose,
	onSelectSession,
	onSelectPane,
	activeSessionKey,
}: SessionModalProps) {
	const [showDashboard, setShowDashboard] = useState(false);

	// Close on Escape
	useEffect(() => {
		if (!isOpen) return;
		const handleKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				onClose();
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [isOpen, onClose]);

	const handleSelectSession = useCallback(
		(session: SessionResponse) => {
			onSelectSession(session);
			onClose();
		},
		[onSelectSession, onClose],
	);

	const handleSelectPane = useCallback(
		(session: SessionResponse, blockId: string) => {
			onSelectPane?.(session, blockId);
			onClose();
		},
		[onSelectPane, onClose],
	);

	if (!isOpen) return null;

	return (
		<div className="fixed inset-0 z-50 flex bg-th-bg">
			{/* Workspace list: takes the free space and shrinks when the
			    dashboard opens, so it stays fully visible beside the panel instead
			    of being covered by it. */}
			<div
				className="flex-1 min-w-0 min-h-0 overflow-hidden h-full"
			>
				<WorkspaceList
					onSelectSession={handleSelectSession}
					onSelectPane={onSelectPane ? handleSelectPane : undefined}
					onClose={onClose}
					activeSessionKey={activeSessionKey}
					onToggleDashboard={() => setShowDashboard((v) => !v)}
					dashboardOpen={showDashboard}
					onOpenSettings={() => requestOpenSettings()}
				/>
			</div>

			{/* Dashboard side panel, at the side it was put on */}
			{showDashboard && (
				<DashboardPanel
					isOpen={true}
					onClose={() => setShowDashboard(false)}
				/>
			)}
		</div>
	);
}
