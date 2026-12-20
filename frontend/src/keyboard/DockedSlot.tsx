import type { ReactNode } from "react";

interface DockedSlotProps {
	/** At the bottom right over the panes, rather than under them at full width. */
	right: boolean;
	/** Its width at the right, once the layout has measured one. */
	width?: number;
	/** Above the walkthrough's overlay, while it is showing the keyboard. */
	raised?: boolean;
	/** The element the layout measures and cuts the panes by. */
	containerRef?: (el: HTMLDivElement | null) => void;
	children: ReactNode;
}

/**
 * Where the tablet's docked keyboard sits, whichever keyboard is in it. The
 * layout decides the side, the width and which panes it cuts from this box
 * alone, so a keyboard of another kind drawn inside is placed the same way.
 */
export function DockedSlot({ right, width, raised, containerRef, children }: DockedSlotProps) {
	return (
		<div
			ref={containerRef}
			data-docked-keyboard={right ? "right" : "full"}
			className={`shrink-0 border-t border-th-border bg-th-bg px-2.5 pt-1.5 pb-2.5 ${
				right
					? `absolute right-0 bottom-0 border-l rounded-tl-lg ${raised ? "z-[10002]" : "z-20"}`
					: raised
						? "relative z-[10002]"
						: ""
			}`}
			// Until the column is measured, the same rule as rightKeyboardWidth.
			style={right ? { width: width ?? "max(560px, 50%)", maxWidth: "100%" } : undefined}
		>
			{children}
		</div>
	);
}
