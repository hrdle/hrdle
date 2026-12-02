import { useCallback, useEffect, useState } from "react";
import type { SessionResponse } from "../../../shared/types";
import { DashboardPanel } from "./DashboardPanel";
import { SettingsScreen } from "./settings/SettingsScreen";
import { WorkspaceList } from "./WorkspaceList";

interface SessionModalProps {
	isOpen: boolean;
	onClose: () => void;
	onSelectSession: (session: SessionResponse) => void;
	onSelectPane?: (session: SessionResponse, paneId: string) => void;
	isTablet?: boolean;
}

export function SessionModal({
	isOpen,
	onClose,
	onSelectSession,
	onSelectPane,
	isTablet,
}: SessionModalProps) {
	const [showDashboard, setShowDashboard] = useState(false);
	const [showSettings, setShowSettings] = useState(false);

	// Close on Escape
	useEffect(() => {
		if (!isOpen || showSettings) return;
		const handleKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				onClose();
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [isOpen, onClose, showSettings]);

	const handleSelectSession = useCallback(
		(session: SessionResponse) => {
			onSelectSession(session);
			onClose();
		},
		[onSelectSession, onClose],
	);

	const handleSelectPane = useCallback(
		(session: SessionResponse, paneId: string) => {
			onSelectPane?.(session, paneId);
			onClose();
		},
		[onSelectPane, onClose],
	);

	if (!isOpen) return null;

	// Desktop only: scale up. Tablet keeps native size so touch targets are
	// unchanged. Applied per-column so the dashboard panel (which self-zooms via
	// its own isTablet) isn't double-scaled.
	const desktopZoom = isTablet ? undefined : { zoom: 1.25 };

	return (
		<div className="fixed inset-0 z-50 flex bg-th-bg">
			{/* Workspace list: takes the free space and shrinks to the left when the
			    dashboard opens, so it stays fully visible beside the panel instead
			    of being covered by it. */}
			<div
				className="flex-1 min-w-0 min-h-0 overflow-hidden h-full"
				style={desktopZoom}
			>
				<WorkspaceList
					onSelectSession={handleSelectSession}
					onSelectPane={onSelectPane ? handleSelectPane : undefined}
					onClose={onClose}
					onToggleDashboard={() => {
						setShowSettings(false);
						setShowDashboard((v) => !v);
					}}
					dashboardOpen={showDashboard}
					onOpenSettings={() => {
						setShowDashboard(false);
						setShowSettings((v) => !v);
					}}
					settingsOpen={showSettings}
				/>
			</div>

			{showSettings && (
				<SettingsScreen
					variant="panel"
					onClose={() => setShowSettings(false)}
					isTablet={isTablet}
				/>
			)}

			{/* Dashboard side panel (right) */}
			{showDashboard && (
				<DashboardPanel
					isOpen={true}
					onClose={() => setShowDashboard(false)}
					isTablet={isTablet}
				/>
			)}
		</div>
	);
}
