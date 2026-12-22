import i18n from "i18next";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { setTerminalRenderer, terminalRenderer, usingCells } from "../cellwire/setting";
import { resubscribeForRenderer } from "../services/mux-connection";
import { showToast } from "../utils/toast";
import { Button } from "./ui/Button";

interface TerminalState {
	/** What was drawing when the terminal failed, which the setting alone does not say. */
	failed: "cells" | "xterm" | null;
}

/**
 * Keeps a terminal that throws from taking the whole page with it, the
 * settings that would undo it included. The cell renderer is on trial, so its
 * failure goes back to xterm.js for good rather than failing again on every
 * load; xterm.js has nothing behind it, and its pane says so. What is drawn
 * inside a terminal without being one has a `PartBoundary` of its own, or its
 * failure would be taken for the renderer's.
 */
export class TerminalBoundary extends Component<{ children: ReactNode }, TerminalState> {
	state: TerminalState = { failed: null };

	static getDerivedStateFromError(): TerminalState {
		return { failed: usingCells() ? "cells" : "xterm" };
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
		return <Failed message="terminal.failed" onRetry={() => this.setState({ failed: null })} />;
	}
}

interface PartProps {
	/** The i18n key of what to say in the part's place. */
	message: "conversation.failed" | "inputBar.failed";
	/** Whose part this is: another pane's is tried afresh. */
	of?: string;
	/** Put away, so its failure is not shown until it is brought back. */
	hidden?: boolean;
	children: ReactNode;
}

/** Keeps the chat, or a keyboard, from taking what is around it along when it throws. */
export class PartBoundary extends Component<PartProps, { failed: boolean }> {
	state = { failed: false };

	static getDerivedStateFromError() {
		return { failed: true };
	}

	componentDidCatch(error: unknown, info: ErrorInfo) {
		console.error(`[Pane] ${this.props.message}:`, error, info.componentStack);
	}

	componentDidUpdate(prev: PartProps) {
		if (this.state.failed && prev.of !== this.props.of) this.setState({ failed: false });
	}

	render() {
		if (!this.state.failed) return this.props.children;
		if (this.props.hidden) return null;
		return <Failed message={this.props.message} onRetry={() => this.setState({ failed: false })} />;
	}
}

function Failed({ message, onRetry }: { message: PartProps["message"] | "terminal.failed"; onRetry: () => void }) {
	const { t } = useTranslation();
	// The keyboard is under the terminal, which keeps the room it has.
	const place =
		message === "inputBar.failed" ? "shrink-0 flex-wrap border-t border-th-border bg-th-bg p-2" : "h-full flex-col p-4";
	return (
		<div role="alert" className={`flex items-center justify-center gap-3 text-center text-th-text-secondary ${place}`}>
			<p>{t(message)}</p>
			<Button onClick={onRetry}>{t("connection.retry")}</Button>
		</div>
	);
}
