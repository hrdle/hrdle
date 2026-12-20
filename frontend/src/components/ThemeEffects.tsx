import { createPortal } from "react-dom";
import { useTheme } from "../hooks/useTheme";

/**
 * Grain over every theme, and the chosen noise over Mono and Phosphor. The
 * layers are drawn into <body> beside #root: inside it they would share its
 * stacking context and slide with its transform. The look of each layer is in
 * index.css (`.fx-*`).
 */
export function ThemeEffects() {
	const { noise } = useTheme();
	return createPortal(
		<>
			<div className="fx-grain" aria-hidden="true" />
			{noise && (
				<div className="fx-noise" aria-hidden="true" data-testid={`fx-${noise}`}>
					{noise === "film" ? (
						<>
							<div className="fx-vignette" />
							<div className="fx-flicker" />
							<div className="fx-scratch" />
							<div className="fx-scratch fx-b" />
							<div className="fx-dust" />
						</>
					) : (
						<>
							<div className="fx-scanlines" />
							<div className="fx-roll" />
							<div className="fx-tear" />
							<div className="fx-tear fx-b" />
						</>
					)}
				</div>
			)}
		</>,
		document.body,
	);
}
