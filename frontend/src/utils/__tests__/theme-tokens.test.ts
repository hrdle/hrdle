import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Screens moved onto the theme tokens stay on them.
 *
 * A neutral written straight into a class (`text-zinc-500`, `bg-white/[0.04]`,
 * `bg-[#0a0a0a]`) is one shade in both themes, which is how light mode came to
 * show a black list under a paper terminal. The tokens (`th-*`) carry a value
 * per theme. A file joins this list once it has been moved; the list grows
 * until it is every component.
 */
const MIGRATED = [
	"components/files/ChangesView.tsx",
	"components/files/CodeViewer.tsx",
	"components/files/CreateMenu.tsx",
	"components/files/DiffViewer.tsx",
	"components/files/FileActionsSheet.tsx",
	"components/files/FileBrowser.tsx",
	"components/files/FileContentView.tsx",
	"components/files/FileEditor.tsx",
	"components/files/FileViewer.tsx",
	"components/files/HtmlViewer.tsx",
	"components/files/ImageViewer.tsx",
	"components/files/JumpSheet.tsx",
	"components/files/MarkdownViewer.tsx",
	"components/files/PromptComposer.tsx",
	"components/files/StlViewer.tsx",
	"components/files/ViewerSettingsMenu.tsx",
	"components/DashboardPanel.tsx",
	"components/dashboard/AgentUsageCard.tsx",
	"components/dashboard/Card.tsx",
	"components/dashboard/DailyUsageChart.tsx",
	"components/dashboard/Dashboard.tsx",
	"components/dashboard/HourlyHeatmap.tsx",
	"components/dashboard/KimiDailyCostChart.tsx",
	"components/dashboard/MobileDashboard.tsx",
	"components/dashboard/NetworkLatency.tsx",
	"components/dashboard/PeerServerCard.tsx",
	"components/dashboard/ServerInfo.tsx",
	"components/dashboard/SttUsageCard.tsx",
	"components/dashboard/UsageChart.tsx",
	"components/dashboard/UsageLimits.tsx",
	"components/DesktopLayout.tsx",
	"components/InputBar.tsx",
	"components/PaneContainer.tsx",
	"components/SessionActionBar.tsx",
	"components/SessionModal.tsx",
	"components/Terminal.tsx",
	"components/UpdatePrompt.tsx",
	"components/WorkspaceList.tsx",
	"components/WorkspaceBoard.tsx",
	"components/workspace-list/CreateSessionModal.tsx",
	"components/workspace-list/HerdrIdRow.tsx",
	"components/workspace-list/PaneRows.tsx",
	"components/workspace-list/SessionItem.tsx",
	"components/workspace-list/SessionMenuDialog.tsx",
];

/**
 * Neutrals that mean the same thing in both themes: an HTML preview is a page
 * on its own white, and a switch's knob is white on its colored track.
 */
const FIXED: Record<string, string[]> = {
	"components/files/HtmlViewer.tsx": ["bg-white"],
	"components/files/ViewerSettingsMenu.tsx": ["after:bg-white"],
};

const NEUTRAL =
	/(?<![\w-])(?:[a-z-]+(?:\/[a-z]+)?:)*(?:bg|text|border|ring|divide|placeholder|from|to|via)-(?:zinc|neutral|gray|slate|stone|white|black|\[#[0-9a-fA-F]{3,8}\])(?![\w-]*:)/g;
/** White text on a saturated button is white in both themes. */
const SATURATED_BG =
	/\bbg-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[5-7]00\b/;

const SRC = join(import.meta.dir, "..", "..");

describe("theme tokens", () => {
	for (const file of MIGRATED) {
		test(`${file} uses no hard-coded neutral`, () => {
			const offenders = readFileSync(join(SRC, file), "utf8")
				.split("\n")
				.flatMap((line, i) =>
					[...line.matchAll(NEUTRAL)]
						.map((m) => m[0])
						.filter((cls) => !(cls === "text-white" && SATURATED_BG.test(line)))
						.filter((cls) => !FIXED[file]?.includes(cls.trim()))
						.map((cls) => `${i + 1}: ${cls}`),
				);
			expect(offenders).toEqual([]);
		});
	}
});
