import i18n from "i18next";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { setTerminalRenderer, terminalRenderer } from "../cellwire/setting";
import { resubscribeForRenderer } from "../services/mux-connection";
import { showToast } from "../utils/toast";
import { Button } from "./ui/Button";

interface State {
	/** The renderer that was drawing when the terminal failed. */
	failed: ReturnType<typeof terminalRenderer> | null;
}

/**
 * Keeps a terminal that throws from taking the whole page with it, the
 * settings that would undo it included. The cell renderer is on trial, so its
 * failure goes back to xterm.js for good rather than failing again on every
 * load; xterm.js has nothing behind it, and its pane says so.
 */
export class TerminalBoundary extends Component<{ children: ReactNode }, State> {
	state: State = { failed: null };

	static getDerivedStateFromError(): State {
		return { failed: terminalRenderer() };
	}

	componentDidCatch(error: unknown, info: ErrorInfo) {
		console.error(`[Terminal] ${this.state.failed} renderer failed:`, error, info.componentStack);
		if (this.state.failed !== "cells") return;
		// Every pane fails at once, and the first to get here has switched them all.
		if (terminalRenderer() === "cells") {
			setTerminalRenderer("xterm");
			resubscribeForRenderer();
			showToast({ text: i18n.t("terminal.fastFailed"), error: true });
		}
		this.setState({ failed: null });
	}

	render() {
		if (this.state.failed === null) return this.props.children;
		if (this.state.failed === "cells") return null;
		return <TerminalFailed onRetry={() => this.setState({ failed: null })} />;
	}
}

function TerminalFailed({ onRetry }: { onRetry: () => void }) {
	const { t } = useTranslation();
	return (
		<div role="alert" className="h-full flex flex-col items-center justify-center gap-3 p-4 text-center text-th-text-secondary">
			<p>{t("terminal.failed")}</p>
			<Button onClick={onRetry}>{t("connection.retry")}</Button>
		</div>
	);
}
